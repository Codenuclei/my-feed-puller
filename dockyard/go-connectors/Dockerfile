FROM golang:1.23-alpine AS builder
WORKDIR /app
COPY go.mod ./
COPY cmd ./cmd
RUN CGO_ENABLED=0 go build -o /dockyard-go-connectors ./cmd/dockyard

FROM alpine:3.21
RUN apk add --no-cache ca-certificates
COPY --from=builder /dockyard-go-connectors /usr/local/bin/dockyard-go-connectors
CMD ["dockyard-go-connectors"]
