package session

import (
	"testing"

	"github.com/ShawnMa123/kcode/internal/wire"
)

func TestStorePersistenceAndCompaction(t *testing.T) {
	dir := t.TempDir()
	st, err := Create(dir, "/workspace", "local-chat-v1")
	if err != nil {
		t.Fatalf("Create failed: %v", err)
	}
	if err := st.AppendMessage(wire.Message{Role: wire.RoleUser, Content: "first question"}); err != nil {
		t.Fatal(err)
	}
	if err := st.AppendMessage(wire.Message{Role: wire.RoleAssistant, Content: "first answer"}); err != nil {
		t.Fatal(err)
	}
	if err := st.AppendCustom("plugin.state", map[string]int{"count": 3}); err != nil {
		t.Fatal(err)
	}

	reopened, err := Open(dir, st.ID())
	if err != nil {
		t.Fatalf("Open failed: %v", err)
	}
	if got := len(reopened.ActiveMessages()); got != 2 {
		t.Fatalf("expected 2 active messages, got %d", got)
	}

	kept := []wire.Message{{Role: wire.RoleUser, Content: "recent follow-up"}}
	if err := reopened.AppendCompaction("- Goal: build kcode", kept); err != nil {
		t.Fatal(err)
	}

	after, err := Latest(dir)
	if err != nil {
		t.Fatalf("Latest failed: %v", err)
	}
	active := after.ActiveMessages()
	if len(active) != 2 {
		t.Fatalf("expected summary + 1 kept message = 2, got %d", len(active))
	}
	if active[1].Content != "recent follow-up" {
		t.Fatalf("unexpected kept message: %+v", active[1])
	}
}
