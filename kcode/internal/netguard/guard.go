package netguard

import (
	"context"
	"fmt"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"strings"
	"sync"
	"time"
)

// EgressBlockedError is returned when an outbound HTTP request violates the intranet firewall.
type EgressBlockedError struct {
	Target string
	Reason string
}

func (e *EgressBlockedError) Error() string {
	if e.Reason != "" {
		return fmt.Sprintf("egress blocked by kcode intranet firewall (%s): %q (only loopback, RFC1918 private IPs, and hosts in KCODE_BASE_URL / KCODE_ALLOWED_HOSTS are permitted)", e.Reason, e.Target)
	}
	return fmt.Sprintf("egress blocked by kcode intranet firewall: %q (only loopback, RFC1918 private IPs, and hosts in KCODE_BASE_URL / KCODE_ALLOWED_HOSTS are permitted)", e.Target)
}

// Guard enforces a dual-layer intranet-only egress policy (URL host + resolved IP on dial).
type Guard struct {
	mu           sync.RWMutex
	allowedHosts map[string]struct{}
	allowExactIP bool
}

// New creates a Guard pre-seeded with optional base URLs or host patterns (supports *.corp.internal).
func New(entries ...string) *Guard {
	g := &Guard{
		allowedHosts: make(map[string]struct{}),
		allowExactIP: true,
	}
	g.AllowEntries(entries...)
	return g
}

// AllowURL extracts and whitelists the hostname from a URL string.
func (g *Guard) AllowURL(raw string) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return
	}
	u, err := url.Parse(raw)
	if err != nil {
		return
	}
	h := normalizeHost(u.Hostname())
	if h == "" {
		return
	}
	g.mu.Lock()
	g.allowedHosts[h] = struct{}{}
	g.mu.Unlock()
}

// AllowEntries registers one or more URLs, hostnames, host:port strings, or *.suffix wildcard patterns.
func (g *Guard) AllowEntries(entries ...string) {
	for _, entry := range entries {
		for _, part := range strings.Split(entry, ",") {
			part = strings.TrimSpace(part)
			if part == "" {
				continue
			}
			if strings.Contains(part, "://") {
				g.AllowURL(part)
				continue
			}
			hostOnly := stripPort(part)
			h := normalizeHost(hostOnly)
			if h == "" {
				continue
			}
			g.mu.Lock()
			g.allowedHosts[h] = struct{}{}
			g.mu.Unlock()
		}
	}
}

// CheckURL validates a destination URL before any network call.
func (g *Guard) CheckURL(raw string) error {
	u, err := url.Parse(raw)
	if err != nil {
		return &EgressBlockedError{Target: raw, Reason: "unparseable URL"}
	}
	scheme := strings.ToLower(u.Scheme)
	switch scheme {
	case "http", "https", "ws", "wss":
	default:
		return &EgressBlockedError{Target: raw, Reason: "disallowed scheme " + scheme}
	}
	host := normalizeHost(u.Hostname())
	if host == "" {
		return &EgressBlockedError{Target: raw, Reason: "empty host"}
	}
	if g.IsHostAllowed(host) {
		return nil
	}
	return &EgressBlockedError{Target: raw, Reason: "host not in intranet allowlist"}
}

// IsHostAllowed returns true if host is localhost, a private/loopback IP, or explicitly whitelisted.
func (g *Guard) IsHostAllowed(host string) bool {
	h := normalizeHost(host)
	if h == "" {
		return false
	}
	if h == "localhost" || strings.HasSuffix(h, ".localhost") {
		return true
	}
	if ip, err := netip.ParseAddr(h); err == nil {
		return isPrivateOrLoopbackIP(ip)
	}
	return g.isExplicitlyAllowed(h)
}

func (g *Guard) isExplicitlyAllowed(host string) bool {
	g.mu.RLock()
	defer g.mu.RUnlock()
	if _, ok := g.allowedHosts[host]; ok {
		return true
	}
	for pattern := range g.allowedHosts {
		if strings.HasPrefix(pattern, "*.") && len(pattern) > 2 {
			suffix := pattern[1:] // ".corp.local"
			if strings.HasSuffix(host, suffix) && len(host) > len(suffix) {
				return true
			}
		}
	}
	return false
}

// NewHTTPClient builds an *http.Client that enforces egress checks at request, redirect, and TCP dial time.
func (g *Guard) NewHTTPClient(timeout time.Duration) *http.Client {
	dialer := &net.Dialer{
		Timeout:   15 * time.Second,
		KeepAlive: 30 * time.Second,
	}
	baseTransport := &http.Transport{
		Proxy:               http.ProxyFromEnvironment,
		MaxIdleConns:        16,
		IdleConnTimeout:     90 * time.Second,
		TLSHandshakeTimeout: 10 * time.Second,
		DialContext: func(ctx context.Context, network, addr string) (net.Conn, error) {
			host, port, err := net.SplitHostPort(addr)
			if err != nil {
				return nil, &EgressBlockedError{Target: addr, Reason: "invalid dial address"}
			}
			// If connecting through a configured corporate proxy, the request-level RoundTripper already
			// validated the target URL. If host is an IP or direct intranet host, validate host/IP directly.
			if !g.IsHostAllowed(host) {
				// Allow dialing an explicit HTTP_PROXY / HTTPS_PROXY host only when ProxyFromEnvironment selected it.
				if !isConfiguredProxyHost(host) {
					return nil, &EgressBlockedError{Target: addr, Reason: "dial host blocked"}
				}
			}
			// For non-explicitly-whitelisted domains (e.g. localhost), verify resolved IPs stay private/loopback
			// to prevent DNS rebinding onto public IPs.
			if ip, err := netip.ParseAddr(normalizeHost(host)); err == nil {
				if !isPrivateOrLoopbackIP(ip) && !g.isExplicitlyAllowed(normalizeHost(host)) && !isConfiguredProxyHost(host) {
					return nil, &EgressBlockedError{Target: addr, Reason: "public IP blocked"}
				}
				return dialer.DialContext(ctx, network, addr)
			}
			if !g.isExplicitlyAllowed(normalizeHost(host)) && !isConfiguredProxyHost(host) {
				ips, err := net.DefaultResolver.LookupNetIP(ctx, "ip", host)
				if err != nil {
					return nil, err
				}
				for _, ip := range ips {
					if !isPrivateOrLoopbackIP(ip) {
						return nil, &EgressBlockedError{Target: addr, Reason: "resolved public IP " + ip.String()}
					}
				}
				if len(ips) > 0 {
					return dialer.DialContext(ctx, network, net.JoinHostPort(ips[0].String(), port))
				}
			}
			return dialer.DialContext(ctx, network, addr)
		},
	}

	return &http.Client{
		Timeout: timeout,
		Transport: &guardedRoundTripper{
			guard: g,
			next:  baseTransport,
		},
		CheckRedirect: func(req *http.Request, via []*http.Request) error {
			if len(via) >= 10 {
				return fmt.Errorf("stopped after 10 redirects")
			}
			return g.CheckURL(req.URL.String())
		},
	}
}

type guardedRoundTripper struct {
	guard *Guard
	next  http.RoundTripper
}

func (rt *guardedRoundTripper) RoundTrip(req *http.Request) (*http.Response, error) {
	if err := rt.guard.CheckURL(req.URL.String()); err != nil {
		return nil, err
	}
	return rt.next.RoundTrip(req)
}

func isPrivateOrLoopbackIP(ip netip.Addr) bool {
	ip = ip.Unmap()
	if ip.IsLoopback() || ip.IsPrivate() || ip.IsLinkLocalUnicast() {
		return true
	}
	// Carrier-grade NAT 100.64.0.0/10 (common for Tailscale/corporate VPNs).
	if ip.Is4() {
		b := ip.As4()
		if b[0] == 100 && b[1] >= 64 && b[1] <= 127 {
			return true
		}
	}
	return false
}

func isConfiguredProxyHost(host string) bool {
	target := normalizeHost(host)
	for _, envName := range []string{"HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy"} {
		val := strings.TrimSpace(getenv(envName))
		if val == "" {
			continue
		}
		if !strings.Contains(val, "://") {
			val = "http://" + val
		}
		if u, err := url.Parse(val); err == nil {
			if normalizeHost(u.Hostname()) == target {
				return true
			}
		}
	}
	return false
}

func normalizeHost(raw string) string {
	h := strings.TrimSpace(strings.ToLower(raw))
	h = strings.TrimPrefix(h, "[")
	h = strings.TrimSuffix(h, "]")
	h = strings.TrimRight(h, ".")
	return h
}

func stripPort(raw string) string {
	if strings.HasPrefix(raw, "[") {
		if idx := strings.Index(raw, "]"); idx != -1 {
			return raw[:idx+1]
		}
		return raw
	}
	if h, _, err := net.SplitHostPort(raw); err == nil {
		return h
	}
	return raw
}
