//go:build dev

package main

import "io/fs"

func getEmbeddedDist() fs.FS {
	return nil
}
