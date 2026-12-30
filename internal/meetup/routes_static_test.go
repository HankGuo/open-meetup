package meetup

import (
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"testing/fstest"

	"github.com/pocketbase/pocketbase"
	"github.com/pocketbase/pocketbase/apis"
	"github.com/pocketbase/pocketbase/core"
)

func TestEmbeddedStaticCachePolicy(t *testing.T) {
	app := pocketbase.NewWithConfig(pocketbase.Config{DefaultDataDir: t.TempDir(), HideStartBanner: true})
	if err := app.Bootstrap(); err != nil {
		t.Fatal(err)
	}
	frontend := fstest.MapFS{
		"index.html":               {Data: []byte(`<!doctype html><div id="root"></div>`)},
		"assets/index-HASH.js":     {Data: []byte(`console.log("hashed")`)},
		"assets/index-HASH.css":    {Data: []byte(`body{color:black}`)},
		"demo-work.html":           {Data: []byte(`<!doctype html><title>Local example</title>`)},
		"assets/not-really-api.js": {Data: []byte(`console.log("asset")`)},
	}
	svc, err := NewService(app, DefaultConfigFromEnv(), frontend)
	if err != nil {
		t.Fatal(err)
	}
	router, err := apis.NewRouter(app)
	if err != nil {
		t.Fatal(err)
	}
	svc.RegisterRoutes(&core.ServeEvent{App: app, Router: router})
	mux, err := router.BuildMux()
	if err != nil {
		t.Fatal(err)
	}
	server := httptest.NewServer(mux)
	t.Cleanup(func() {
		server.Close()
		svc.Shutdown()
		_ = app.ResetBootstrapState()
	})

	for _, test := range []struct {
		path      string
		wantCache string
		wantBody  string
	}{
		{"/assets/index-HASH.js", "public, max-age=31536000, immutable", "hashed"},
		{"/assets/index-HASH.css", "public, max-age=31536000, immutable", "color:black"},
		{"/", "no-cache", "root"},
		{"/client-side-route", "no-cache", "root"},
		{"/demo-work.html", "no-cache", "Local example"},
	} {
		t.Run(test.path, func(t *testing.T) {
			resp, err := server.Client().Get(server.URL + test.path)
			if err != nil {
				t.Fatal(err)
			}
			defer resp.Body.Close()
			body, err := io.ReadAll(resp.Body)
			if err != nil {
				t.Fatal(err)
			}
			if resp.StatusCode != http.StatusOK || resp.Header.Get("Cache-Control") != test.wantCache {
				t.Fatalf("HTTP %d Cache-Control=%q, want %q", resp.StatusCode, resp.Header.Get("Cache-Control"), test.wantCache)
			}
			if !strings.Contains(string(body), test.wantBody) {
				t.Fatalf("response body %q does not contain %q", body, test.wantBody)
			}
		})
	}
	if got := staticCacheControl("/assets-not-a-directory/file.js"); got != "no-cache" {
		t.Fatalf("non-assets path cache policy = %q", got)
	}
}
