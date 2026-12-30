package meetup

import (
	"errors"
	"net"
	"net/http"
	"net/url"
	"strings"
)

func isMeetupAPIPath(path string) bool {
	for _, prefix := range []string{
		"/api/room/",
		"/api/rooms/",
		"/api/uploads/",
		"/api/realtime/",
		"/api/rpc/",
		"/api/cocreate/",
	} {
		if strings.HasPrefix(path, prefix) {
			return true
		}
	}
	return false
}

func requestOriginAllowed(r *http.Request) bool {
	origin := strings.TrimSpace(r.Header.Get("Origin"))
	if origin == "" {
		return !strings.EqualFold(strings.TrimSpace(r.Header.Get("Sec-Fetch-Site")), "cross-site")
	}
	if origin == "null" {
		return false
	}
	parsed, err := url.Parse(origin)
	if err != nil || parsed.Host == "" {
		return false
	}
	scheme := "http"
	if r.TLS != nil {
		scheme = "https"
	}
	return parsed.Scheme == scheme && parsed.Host == r.Host
}

func requiresJSONBody(r *http.Request) bool {
	if r.Method != http.MethodPost {
		return false
	}
	for _, prefix := range []string{"/api/rpc/", "/api/room/ticket-check", "/api/cocreate/config"} {
		if strings.HasPrefix(r.URL.Path, prefix) {
			return true
		}
	}
	return false
}

func isJSONContentType(value string) bool {
	return strings.EqualFold(strings.TrimSpace(strings.Split(value, ";")[0]), "application/json")
}

func validateServeSecurity(cfg Config, addr string) error {
	if isLoopbackListenAddress(addr) {
		return nil
	}
	if strings.TrimSpace(cfg.HostPassword) == "" || cfg.HostPassword == "12345678" || len([]rune(cfg.HostPassword)) < 6 {
		return errors.New("a non-default host password of at least 6 characters is required when listening beyond loopback")
	}
	return nil
}

func isLoopbackListenAddress(addr string) bool {
	host, _, err := net.SplitHostPort(strings.TrimSpace(addr))
	if err != nil {
		return false
	}
	if strings.EqualFold(host, "localhost") {
		return true
	}
	ip := net.ParseIP(host)
	return ip != nil && ip.IsLoopback()
}
