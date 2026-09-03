# Multi-stage build for the fast-git publish server.
#
#   docker build -t fast-git-server ./cmd/server
#   docker run --rm -p 8080:8080 \
#     -v $PWD/data:/data \
#     -v $PWD/cmd/server/releases.json:/releases.json:ro \
#     fast-git-server
#
# Using alpine for the final image keeps it ~20MB. The static binary
# is built with CGO disabled so we can scratch it down to `gcr.io/
# distroless/static` if we ever need a slimmer image; alpine is friendlier
# for a first pass (TLS root certs out of the box, easy `apk add` for
# shell-tools during debugging).

# ----- build stage -----
FROM golang:1.25-alpine AS builder

WORKDIR /src

# Cache module downloads separately from source so a code-only change
# doesn't re-download the dependency graph.
COPY go.mod go.sum ./
RUN go mod download

# Copy the whole repo. For a real-world setup you'd copy just cmd/server
# + the go.mod, but since the server is in this same module there's no
# harm in copying everything.
COPY . .

ENV CGO_ENABLED=0 GOOS=linux GOARCH=amd64
RUN go build -trimpath -ldflags "-s -w" -o /out/fastgit-server ./cmd/server

# ----- runtime stage -----
FROM alpine:3.20

# ca-certificates for any future HTTPS calls (not strictly needed today
# since the server only speaks plain HTTP, but cheap insurance).
# tzdata gives us accurate local-time stamps in logs without the user
# having to apt-install anything.
RUN apk add --no-cache ca-certificates tzdata wget

RUN addgroup -S fastgit && adduser -S fastgit -G fastgit
WORKDIR /app

COPY --from=builder /out/fastgit-server /app/fastgit-server
COPY cmd/server/releases.json /app/releases.json

RUN mkdir -p /app/data/uploads && chown -R fastgit:fastgit /app
USER fastgit

ENV ADDR=:8080 \
    DATA=/app/data \
    RELEASES=/app/releases.json

EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=3s --start-period=10s --retries=3 \
  CMD wget -qO- http://127.0.0.1:8080/health || exit 1

ENTRYPOINT ["/app/fastgit-server"]
