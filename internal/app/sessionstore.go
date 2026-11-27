package app

import (
	"encoding/json"
	"os"
	"path/filepath"
	"sort"
	"sync"
	"time"
)

type chatSession struct {
	ID            string `json:"id"`
	WorkspaceID   string `json:"workspaceId"`
	Title         string `json:"title"`
	PiSessionPath string `json:"piSessionPath,omitempty"`
	CreatedAt     int64  `json:"createdAt"`
}

type chatMessage struct {
	ID        string  `json:"id"`
	SessionID string  `json:"sessionId"`
	Role      string  `json:"role"`
	Content   string  `json:"content"`
	ScopeJSON *string `json:"scopeJson,omitempty"`
	CreatedAt int64   `json:"createdAt"`
}

type chatStoreData struct {
	Sessions []chatSession `json:"sessions"`
	Messages []chatMessage `json:"messages"`
}

// chatStore is the session index (the source of truth for messages is pi's JSONL).
type chatStore struct {
	mu   sync.Mutex
	path string
	data chatStoreData
}

func newChatStore(userData string) *chatStore {
	s := &chatStore{}
	if userData != "" {
		s.path = filepath.Join(userData, "chat.json")
		s.load()
	}
	return s
}

func (s *chatStore) load() {
	data, err := os.ReadFile(s.path)
	if err != nil {
		return
	}
	_ = json.Unmarshal(data, &s.data)
}

func (s *chatStore) saveLocked() {
	if s.path == "" {
		return
	}
	payload, err := json.Marshal(s.data)
	if err != nil {
		return
	}
	_ = os.MkdirAll(filepath.Dir(s.path), 0o755)
	tmp := s.path + ".tmp"
	if os.WriteFile(tmp, payload, 0o644) == nil {
		_ = os.Rename(tmp, s.path)
	}
}

func (s *chatStore) ensureSession(id, workspaceID, title string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, session := range s.data.Sessions {
		if session.ID == id {
			return
		}
	}
	runes := []rune(title)
	if len(runes) > 80 {
		title = string(runes[:80])
	}
	s.data.Sessions = append(s.data.Sessions, chatSession{
		ID: id, WorkspaceID: workspaceID, Title: title, CreatedAt: nowMillis(),
	})
	s.saveLocked()
}

func (s *chatStore) setPiSessionPath(id, piPath string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for i := range s.data.Sessions {
		if s.data.Sessions[i].ID == id {
			s.data.Sessions[i].PiSessionPath = piPath
			s.saveLocked()
			return
		}
	}
}

func (s *chatStore) getSession(id string) *chatSession {
	s.mu.Lock()
	defer s.mu.Unlock()
	for i := range s.data.Sessions {
		if s.data.Sessions[i].ID == id {
			session := s.data.Sessions[i]
			return &session
		}
	}
	return nil
}

func (s *chatStore) listSessions(workspaceID string) []SessionMeta {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := []SessionMeta{}
	for _, session := range s.data.Sessions {
		if session.WorkspaceID != workspaceID {
			continue
		}
		out = append(out, SessionMeta{ID: session.ID, Title: session.Title, CreatedAt: session.CreatedAt})
	}
	sort.Slice(out, func(i, j int) bool { return out[i].CreatedAt > out[j].CreatedAt })
	return out
}

func (s *chatStore) addMessage(message chatMessage) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for i := range s.data.Messages {
		if s.data.Messages[i].ID == message.ID {
			s.data.Messages[i] = message
			s.saveLocked()
			return
		}
	}
	s.data.Messages = append(s.data.Messages, message)
	s.saveLocked()
}

// deleteSession removes a session and its message index (the JSONL transcript is removed
// separately by sessionLog).
func (s *chatStore) deleteSession(sessionID string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	sessions := s.data.Sessions[:0]
	for _, session := range s.data.Sessions {
		if session.ID != sessionID {
			sessions = append(sessions, session)
		}
	}
	s.data.Sessions = sessions
	messages := s.data.Messages[:0]
	for _, message := range s.data.Messages {
		if message.SessionID != sessionID {
			messages = append(messages, message)
		}
	}
	s.data.Messages = messages
	s.saveLocked()
}

func (s *chatStore) listMessages(sessionID string) []chatMessage {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := []chatMessage{}
	for _, message := range s.data.Messages {
		if message.SessionID == sessionID {
			out = append(out, message)
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].CreatedAt < out[j].CreatedAt })
	return out
}

func (s *chatStore) close() {
	s.mu.Lock()
	s.saveLocked()
	s.mu.Unlock()
}

func nowMillis() int64 { return time.Now().UnixMilli() }
