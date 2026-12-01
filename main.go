package main

import (
	"context"
	"errors"
	"log"
	"net/http"
	"os"
	"os/signal"
	"strconv"
	"strings"
	"syscall"
	"time"

	"homewire/server"
)

func main() {
	host := strings.TrimSpace(os.Getenv("HOST"))
	if host == "" {
		host = "127.0.0.1"
	}

	port := server.DefaultPort
	if rawPort := strings.TrimSpace(os.Getenv("PORT")); rawPort != "" {
		parsed, err := strconv.Atoi(rawPort)
		if err != nil {
			log.Fatalf("[server] Invalid PORT %q: %v", rawPort, err)
		}
		port = parsed
	}

	embeddedFS := getEmbeddedDist()
	if strings.TrimSpace(os.Getenv("STATIC_DIR")) != "" {
		embeddedFS = nil
	}

	running, err := server.Start(server.StartOptions{
		Host: host,
		Port: port,
		AppOptions: server.Options{
			LookupURL:    strings.TrimSpace(os.Getenv("HMIP_LOOKUP_URL")),
			DevURL:       strings.TrimSpace(os.Getenv("HOMEWIRE_DEV_URL")),
			FrontendPort: strings.TrimSpace(os.Getenv("FRONTEND_PORT")),
			StaticDir:    strings.TrimSpace(os.Getenv("STATIC_DIR")),
			StaticFS:     embeddedFS,
		},
	})
	if err != nil {
		log.Fatalf("[server] Fatal startup error: %v", err)
	}

	stop := make(chan os.Signal, 1)
	signal.Notify(stop, os.Interrupt, syscall.SIGTERM)

	select {
	case <-stop:
		log.Println("[server] Shutting down...")
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if err := running.Close(ctx); err != nil {
			log.Printf("[server] Shutdown error: %v", err)
		}
	case err := <-running.Err():
		if err != nil && !errors.Is(err, http.ErrServerClosed) {
			log.Fatalf("[server] Server exited with error: %v", err)
		}
	}
}
