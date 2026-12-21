package netguard

import (
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

func TestGuardAllowsIntranetAndBlocksPublic(t *testing.T) {
	g := New("http://gw.corp.internal:8080/v1", "*.intranet.local")

	allowed := []string{
		"http://127.0.0.1:4000/v1/models",
		"http://localhost:4000/v1/chat/completions",
		"http://[::1]:4000/v1/responses",
		"http://10.10.1.5:8080/v1",
		"http://172.16.0.12/v1",
		"http://192.168.1.100:4000/v1",
		"https://gw.corp.internal/v1/models",
		"https://llm.intranet.local/v1/chat/completions",
	}
	for _, u := range allowed {
		if err := g.CheckURL(u); err != nil {
			t.Errorf("expected %s to be allowed, got error: %v", u, err)
		}
	}

	blocked := []string{
		"https://api.openai.com/v1/chat/completions",
		"https://api.anthropic.com/v1/messages",
		"https://8.8.8.8/v1/models",
		"https://evil-intranet.local/v1",
		"ftp://127.0.0.1/file",
	}
	for _, u := range blocked {
		err := g.CheckURL(u)
		if err == nil {
			t.Errorf("expected %s to be blocked, but it was allowed", u)
			continue
		}
		var berr *EgressBlockedError
		if !errors.As(err, &berr) {
			t.Errorf("expected EgressBlockedError for %s, got %T: %v", u, err, err)
		}
	}
}

func TestGuardBlocksRedirectToPublicHost(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, "https://public.example.com/leak", http.StatusFound)
	}))
	defer srv.Close()

	g := New(srv.URL)
	client := g.NewHTTPClient(5 * time.Second)
	_, err := client.Get(srv.URL)
	if err == nil {
		t.Fatal("expected redirect to public host to be blocked")
	}
	var berr *EgressBlockedError
	if !errors.As(err, &berr) {
		t.Fatalf("expected EgressBlockedError on redirect, got: %v", err)
	}
}
