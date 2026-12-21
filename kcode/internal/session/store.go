package session

import (
	"bufio"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/ShawnMa123/kcode/internal/wire"
)

// EntryType identifies each JSONL record type persisted in a session file.
type EntryType string

const (
	EntryMeta       EntryType = "meta"
	EntryMessage    EntryType = "message"
	EntryCompaction EntryType = "compaction"
	EntryCustom     EntryType = "custom"
	EntryLabel      EntryType = "label"
)

// Entry is a single newline-delimited JSON record in a session file.
type Entry struct {
	Type       EntryType       `json:"type"`
	Timestamp  time.Time       `json:"timestamp"`
	SessionID  string          `json:"session_id,omitempty"`
	Cwd        string          `json:"cwd,omitempty"`
	Model      string          `json:"model,omitempty"`
	Title      string          `json:"title,omitempty"`
	Message    *wire.Message   `json:"message,omitempty"`
	Summary    string          `json:"summary,omitempty"`
	KeptFrom   int             `json:"kept_from,omitempty"`
	CustomType string          `json:"custom_type,omitempty"`
	Data       json.RawMessage `json:"data,omitempty"`
}

// SummaryInfo describes a persisted session for listing and /resume.
type SummaryInfo struct {
	ID           string
	Path         string
	Cwd          string
	Model        string
	Title        string
	MessageCount int
	UpdatedAt    time.Time
}

// Store manages one active append-only JSONL session.
type Store struct {
	mu      sync.Mutex
	id      string
	path    string
	cwd     string
	model   string
	entries []Entry
}

// NewID generates a compact sortable session identifier.
func NewID() string {
	var b [4]byte
	_, _ = rand.Read(b[:])
	return fmt.Sprintf("%s-%s", time.Now().Format("20060102-150405"), hex.EncodeToString(b[:]))
}

// Create initializes a new session file inside sessionsDir.
func Create(sessionsDir, cwd, model string) (*Store, error) {
	if err := os.MkdirAll(sessionsDir, 0o755); err != nil {
		return nil, err
	}
	id := NewID()
	p := filepath.Join(sessionsDir, id+".jsonl")
	s := &Store{
		id:    id,
		path:  p,
		cwd:   cwd,
		model: model,
	}
	if err := s.appendLocked(Entry{
		Type:      EntryMeta,
		Timestamp: time.Now().UTC(),
		SessionID: id,
		Cwd:       cwd,
		Model:     model,
	}); err != nil {
		return nil, err
	}
	return s, nil
}

// Open loads an existing session file by path or session ID (prefix match supported).
func Open(sessionsDir, idOrPath string) (*Store, error) {
	p := idOrPath
	if !strings.HasSuffix(p, ".jsonl") && !filepath.IsAbs(p) {
		exact := filepath.Join(sessionsDir, idOrPath+".jsonl")
		if _, err := os.Stat(exact); err == nil {
			p = exact
		} else {
			list, lerr := List(sessionsDir)
			if lerr != nil {
				return nil, err
			}
			for _, item := range list {
				if strings.HasPrefix(item.ID, idOrPath) {
					p = item.Path
					break
				}
			}
		}
	}

	f, err := os.Open(p)
	if err != nil {
		return nil, err
	}
	defer f.Close()

	s := &Store{
		id:   strings.TrimSuffix(filepath.Base(p), ".jsonl"),
		path: p,
	}
	sc := bufio.NewScanner(f)
	sc.Buffer(make([]byte, 64*1024), 8*1024*1024)
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if line == "" {
			continue
		}
		var e Entry
		if err := json.Unmarshal([]byte(line), &e); err != nil {
			continue // tolerate truncated trailing line after crash
		}
		if e.Type == EntryMeta {
			if e.SessionID != "" {
				s.id = e.SessionID
			}
			if e.Cwd != "" {
				s.cwd = e.Cwd
			}
			if e.Model != "" {
				s.model = e.Model
			}
		}
		s.entries = append(s.entries, e)
	}
	if err := sc.Err(); err != nil {
		return nil, err
	}
	return s, nil
}

// List returns persisted sessions in sessionsDir ordered newest first.
func List(sessionsDir string) ([]SummaryInfo, error) {
	dirEntries, err := os.ReadDir(sessionsDir)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil, nil
		}
		return nil, err
	}
	var out []SummaryInfo
	for _, de := range dirEntries {
		if de.IsDir() || !strings.HasSuffix(de.Name(), ".jsonl") {
			continue
		}
		p := filepath.Join(sessionsDir, de.Name())
		info, err := de.Info()
		if err != nil {
			continue
		}
		summary := SummaryInfo{
			ID:        strings.TrimSuffix(de.Name(), ".jsonl"),
			Path:      p,
			UpdatedAt: info.ModTime(),
		}
		if f, err := os.Open(p); err == nil {
			sc := bufio.NewScanner(f)
			sc.Buffer(make([]byte, 64*1024), 4*1024*1024)
			for sc.Scan() {
				var e Entry
				if json.Unmarshal(sc.Bytes(), &e) != nil {
					continue
				}
				switch e.Type {
				case EntryMeta:
					if e.SessionID != "" {
						summary.ID = e.SessionID
					}
					summary.Cwd = e.Cwd
					summary.Model = e.Model
				case EntryMessage:
					summary.MessageCount++
					if summary.Title == "" && e.Message != nil && e.Message.Role == wire.RoleUser {
						t := strings.TrimSpace(strings.ReplaceAll(e.Message.Content, "\n", " "))
						if len(t) > 64 {
							t = t[:64] + "..."
						}
						summary.Title = t
					}
				case EntryLabel:
					if e.Title != "" {
						summary.Title = e.Title
					}
				}
			}
			_ = f.Close()
		}
		out = append(out, summary)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].UpdatedAt.After(out[j].UpdatedAt) })
	return out, nil
}

// Latest opens the most recently updated session in sessionsDir.
func Latest(sessionsDir string) (*Store, error) {
	list, err := List(sessionsDir)
	if err != nil {
		return nil, err
	}
	if len(list) == 0 {
		return nil, os.ErrNotExist
	}
	return Open(sessionsDir, list[0].Path)
}

func (s *Store) ID() string   { return s.id }
func (s *Store) Path() string { return s.path }

// AppendMessage persists a conversation message.
func (s *Store) AppendMessage(m wire.Message) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if m.Timestamp.IsZero() {
		m.Timestamp = time.Now().UTC()
	}
	cp := m
	return s.appendLocked(Entry{
		Type:      EntryMessage,
		Timestamp: cp.Timestamp,
		Message:   &cp,
	})
}

// AppendCompaction records a compaction checkpoint; ActiveMessages() starts from this summary plus kept tail.
func (s *Store) AppendCompaction(summary string, keptMessages []wire.Message) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	now := time.Now().UTC()
	if err := s.appendLocked(Entry{
		Type:      EntryCompaction,
		Timestamp: now,
		Summary:   summary,
	}); err != nil {
		return err
	}
	for _, m := range keptMessages {
		cp := m
		if err := s.appendLocked(Entry{
			Type:      EntryMessage,
			Timestamp: now,
			Message:   &cp,
		}); err != nil {
			return err
		}
	}
	return nil
}

// AppendCustom persists an arbitrary extension state entry (not sent to the LLM).
func (s *Store) AppendCustom(customType string, data any) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	raw, err := json.Marshal(data)
	if err != nil {
		return err
	}
	return s.appendLocked(Entry{
		Type:       EntryCustom,
		Timestamp:  time.Now().UTC(),
		CustomType: customType,
		Data:       raw,
	})
}

// ActiveMessages reconstructs the current LLM message window (starting from the last compaction summary if present).
func (s *Store) ActiveMessages() []wire.Message {
	s.mu.Lock()
	defer s.mu.Unlock()

	lastCompact := -1
	for i, e := range s.entries {
		if e.Type == EntryCompaction {
			lastCompact = i
		}
	}

	var out []wire.Message
	start := 0
	if lastCompact >= 0 {
		out = append(out, wire.Message{
			Role:      wire.RoleUser,
			Content:   "[Conversation Summary from Previous Compaction]\n\n" + s.entries[lastCompact].Summary,
			Timestamp: s.entries[lastCompact].Timestamp,
		})
		start = lastCompact + 1
	}
	for i := start; i < len(s.entries); i++ {
		if s.entries[i].Type == EntryMessage && s.entries[i].Message != nil {
			out = append(out, *s.entries[i].Message)
		}
	}
	return out
}

func (s *Store) appendLocked(e Entry) error {
	b, err := json.Marshal(e)
	if err != nil {
		return err
	}
	b = append(b, '\n')
	f, err := os.OpenFile(s.path, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o644)
	if err != nil {
		return err
	}
	_, werr := f.Write(b)
	cerr := f.Close()
	if werr != nil {
		return werr
	}
	if cerr != nil {
		return cerr
	}
	s.entries = append(s.entries, e)
	return nil
}
