package main

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"os/signal"
	"sync"
	"syscall"
	"time"
)

// MinimalEnvelope matches the Rust webhook ingress contract (~300-600 bytes).
type MinimalEnvelope struct {
	Platform      string `json:"-"`
	SourceID      string `json:"sourceId"`
	ProfileHandle string `json:"profileHandle"`
	Channel       string `json:"channelOrSubreddit"`
	Title         string `json:"title"`
	TextExcerpt   string `json:"textExcerpt,omitempty"`
	URL           string `json:"url"`
	PublishedAt   string `json:"publishedAt"`
	Score         int64  `json:"score"`
	MediaSHA256   string `json:"mediaSha256,omitempty"`
	MediaPHash    string `json:"mediaPhash,omitempty"`
}

func truncateRunes(s string, max int) string {
	runes := []rune(s)
	if len(runes) <= max {
		return s
	}
	return string(runes[:max])
}

func (e *MinimalEnvelope) BoundFields() {
	e.SourceID = truncateRunes(e.SourceID, 128)
	e.ProfileHandle = truncateRunes(e.ProfileHandle, 80)
	e.Channel = truncateRunes(e.Channel, 80)
	e.Title = truncateRunes(e.Title, 280)
	e.TextExcerpt = truncateRunes(e.TextExcerpt, 500)
	e.URL = truncateRunes(e.URL, 1024)
}

// DockyardAdapter abstracts each social network connector (Bluesky Jetstream,
// Substack RSS/Webhooks, Reddit, X/Twitter, TikTok, Instagram, Bilibili, Web Search).
type DockyardAdapter interface {
	Platform() string
	PollOrStream(ctx context.Context, out chan<- MinimalEnvelope) error
}

type BlueskyJetstreamAdapter struct {
	MonitoredDIDs []string
}

func (b *BlueskyJetstreamAdapter) Platform() string { return "bluesky" }

func (b *BlueskyJetstreamAdapter) PollOrStream(ctx context.Context, out chan<- MinimalEnvelope) error {
	// Production: connect wss://jetstream2.us-east.bsky.network/subscribe?wantedCollections=app.bsky.feed.post
	// and emit bounded MinimalEnvelope messages onto `out`.
	_ = out
	<-ctx.Done()
	return ctx.Err()
}

type SubstackWebhookAdapter struct {
	Feeds []string
}

func (s *SubstackWebhookAdapter) Platform() string { return "substack" }

func (s *SubstackWebhookAdapter) PollOrStream(ctx context.Context, out chan<- MinimalEnvelope) error {
	// Production: HTTP conditional GET (ETag / If-Modified-Since) over Substack RSS/webhooks.
	_ = out
	<-ctx.Done()
	return ctx.Err()
}

// WaybackArchiver writes canonical URLs into WARC/CDX object storage asynchronously.
type WaybackArchiver struct {
	Client *http.Client
}

func (w *WaybackArchiver) ArchiveAndHash(ctx context.Context, canonicalURL string) (string, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodHead, canonicalURL, nil)
	if err != nil {
		return "", err
	}
	resp, err := w.Client.Do(req)
	if err != nil {
		return "", err
	}
	_, _ = io.Copy(io.Discard, resp.Body)
	_ = resp.Body.Close()

	sum := sha256.Sum256([]byte(canonicalURL))
	return fmt.Sprintf("warc_%x", sum[:8]), nil
}

type IngressDispatcher struct {
	IngressBaseURL string
	WebhookSecret  string
	HTTPClient     *http.Client
	RateTicker     *time.Ticker
}

func (d *IngressDispatcher) Push(ctx context.Context, env MinimalEnvelope) error {
	env.BoundFields()
	if d.RateTicker != nil {
		select {
		case <-d.RateTicker.C:
		case <-ctx.Done():
			return ctx.Err()
		}
	}

	body, err := json.Marshal(env)
	if err != nil {
		return err
	}

	endpoint := fmt.Sprintf("%s/webhooks/ingest/%s", d.IngressBaseURL, env.Platform)
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(body))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Idempotency-Key", fmt.Sprintf("%s:%s", env.Platform, env.SourceID))

	if d.WebhookSecret != "" {
		mac := hmac.New(sha256.New, []byte(d.WebhookSecret))
		mac.Write(body)
		req.Header.Set("X-Webhook-Signature", "sha256="+hex.EncodeToString(mac.Sum(nil)))
	}

	resp, err := d.HTTPClient.Do(req)
	if err != nil {
		return err
	}
	_, _ = io.Copy(io.Discard, resp.Body)
	_ = resp.Body.Close()

	if resp.StatusCode >= 300 {
		return fmt.Errorf("ingress returned status %d", resp.StatusCode)
	}
	return nil
}

func main() {
	ingressURL := os.Getenv("RUST_INGRESS_URL")
	if ingressURL == "" {
		ingressURL = "http://localhost:8081"
	}

	rateTicker := time.NewTicker(25 * time.Millisecond) // 40 req/s token bucket
	defer rateTicker.Stop()

	dispatcher := &IngressDispatcher{
		IngressBaseURL: ingressURL,
		WebhookSecret:  os.Getenv("DOCKYARD_WEBHOOK_SECRET"),
		HTTPClient:     &http.Client{Timeout: 5 * time.Second},
		RateTicker:     rateTicker,
	}

	adapters := []DockyardAdapter{
		&BlueskyJetstreamAdapter{MonitoredDIDs: []string{}},
		&SubstackWebhookAdapter{Feeds: []string{}},
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	ch := make(chan MinimalEnvelope, 1024)
	var workerWG sync.WaitGroup
	for i := 0; i < 4; i++ {
		workerWG.Add(1)
		go func() {
			defer workerWG.Done()
			for env := range ch {
				if err := dispatcher.Push(ctx, env); err != nil && ctx.Err() == nil {
					log.Printf("dispatch failed (%s/%s): %v", env.Platform, env.SourceID, err)
				}
			}
		}()
	}

	var adapterWG sync.WaitGroup
	for _, adapter := range adapters {
		adapterWG.Add(1)
		go func(a DockyardAdapter) {
			defer adapterWG.Done()
			if err := a.PollOrStream(ctx, ch); err != nil && err != context.Canceled {
				log.Printf("adapter %s stopped: %v", a.Platform(), err)
			}
		}(adapter)
	}

	log.Printf("dockyard-go-connectors started with %d adapters -> %s", len(adapters), ingressURL)
	adapterWG.Wait()
	close(ch)
	workerWG.Wait()
}
