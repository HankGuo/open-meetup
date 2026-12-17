package main

import (
	"embed"
	"io/fs"
)

//go:embed all:client/dist
var embeddedClientDist embed.FS

func embeddedFrontendFS() fs.FS {
	sub, err := fs.Sub(embeddedClientDist, "client/dist")
	if err != nil {
		return nil
	}
	return sub
}
