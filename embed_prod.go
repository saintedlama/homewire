//go:build !dev

package main

import (
	"embed"
	"io/fs"
)

//go:embed all:frontend/dist
var embeddedFrontend embed.FS

func getEmbeddedDist() fs.FS {
	sub, err := fs.Sub(embeddedFrontend, "frontend/dist")
	if err != nil {
		return nil
	}
	return sub
}
