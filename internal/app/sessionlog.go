package app

// Session transcripts: one append-only JSONL per app session (userData/sessions/<id>.jsonl),
// used to rebuild multi-turn context and replay history; unrelated to pi.

import (
	"encoding/json"
	"os"
	"path/filepath"
	"sync"
)

type sessionEntry struct {
	Type       string           `json:"type"`
	ID         string           `json:"id"`
	Role       string           `json:"role"`
	Content    string           `json:"content,omitempty"`
	Thinking   string           `json:"thinking,omitempty"`
	ToolCalls  []ReplayToolCall `json:"toolCalls,omitempty"`
	ToolName   string           `json:"toolName,omitempty"`
	ToolCallID string           `json:"toolCallId,omitempty"`
	IsError    bool             `json:"isError,omitempty"`
	Model      string           `json:"model,omitempty"`
	Usage      *LLMUsage        `json:"usage,omitempty"`
	Timestamp  int64            `json:"timestamp"`
}

type sessionLog struct {
	mu  sync.Mutex
	dir string
}

func newSessionLog(dir string) *sessionLog {
	if dir != "" {
		_ = os.MkdirAll(dir, 0o755)
	}
	return &sessionLog{dir: dir}
}

func (l *sessionLog) path(sessionID string) string {
	return filepath.Join(l.dir, sessionID+".jsonl")
}

func (l *sessionLog) append(sessionID string, entry sessionEntry) error {
	if l.dir == "" {
		return nil
	}
	entry.Type = "message"
	if entry.Timestamp == 0 {
		entry.Timestamp = nowMillis()
	}
	data, err := json.Marshal(entry)
	if err != nil {
		return err
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	file, err := os.OpenFile(l.path(sessionID), os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o644)
	if err != nil {
		return err
	}
	defer file.Close()
	_, err = file.Write(append(data, '\n'))
	return err
}

// remove deletes a session transcript; a missing file is treated as already deleted.
func (l *sessionLog) remove(sessionID string) error {
	if l.dir == "" {
		return nil
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	err := os.Remove(l.path(sessionID))
	if err != nil && !os.IsNotExist(err) {
		return err
	}
	return nil
}

func (l *sessionLog) read(sessionID string) []sessionEntry {
	if l.dir == "" {
		return nil
	}
	l.mu.Lock()
	data, err := os.ReadFile(l.path(sessionID))
	l.mu.Unlock()
	if err != nil {
		return nil
	}
	entries := []sessionEntry{}
	start := 0
	for i := 0; i <= len(data); i++ {
		if i < len(data) && data[i] != '\n' {
			continue
		}
		line := data[start:i]
		start = i + 1
		if len(line) == 0 {
			continue
		}
		var entry sessionEntry
		if json.Unmarshal(line, &entry) == nil && entry.Role != "" {
			entries = append(entries, entry)
		}
	}
	return entries
}
