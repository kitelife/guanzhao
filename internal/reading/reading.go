// Package reading persists the per-project reading session (open tabs, active tab and
// scroll offsets) so restarting the app resumes where the user left off.
package reading

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"dev.guanzhao.app/desktop/internal/model"
)

const (
	maxOpenFiles = 100
	maxScrollTop = 10_000_000
)

type stateFile struct {
	LastProject string                               `json:"lastProject"`
	Projects    map[string]model.ReadingProjectState `json:"projects"`
}

// Store owns reading-state.json under the app's userData directory.
type Store struct {
	mu   sync.Mutex
	file string
	data stateFile
}

// New loads the reading state; a missing or corrupt file starts empty.
func New(userData string) *Store {
	s := &Store{file: filepath.Join(userData, "reading-state.json")}
	s.load()
	return s
}

func (s *Store) load() {
	payload, err := os.ReadFile(s.file)
	if err != nil {
		return
	}
	var data stateFile
	if err := json.Unmarshal(payload, &data); err != nil {
		return
	}
	if data.Projects == nil {
		data.Projects = map[string]model.ReadingProjectState{}
	}
	s.mu.Lock()
	s.data = data
	s.mu.Unlock()
}

// LastProject returns the project that was open when the app last saved its state.
func (s *Store) LastProject() string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.data.LastProject
}

// Project returns a copy of the saved state for root (empty state when unknown).
func (s *Store) Project(root string) model.ReadingProjectState {
	s.mu.Lock()
	defer s.mu.Unlock()
	state, ok := s.data.Projects[strings.TrimSpace(root)]
	if !ok {
		return emptyState()
	}
	return cloneState(state)
}

// Save records the state for root and makes it the project to restore on next launch.
func (s *Store) Save(root string, state model.ReadingProjectState) error {
	root = strings.TrimSpace(root)
	if root == "" {
		return nil
	}
	clean := sanitize(state)
	clean.UpdatedAt = time.Now().Unix()
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.data.Projects == nil {
		s.data.Projects = map[string]model.ReadingProjectState{}
	}
	s.data.Projects[root] = clean
	s.data.LastProject = root
	return s.saveLocked()
}

func (s *Store) saveLocked() error {
	if s.file == "" {
		return nil
	}
	if err := os.MkdirAll(filepath.Dir(s.file), 0o755); err != nil {
		return err
	}
	payload, err := json.MarshalIndent(s.data, "", "  ")
	if err != nil {
		return err
	}
	tmp := s.file + ".tmp"
	if err := os.WriteFile(tmp, append(payload, '\n'), 0o644); err != nil {
		return err
	}
	return os.Rename(tmp, s.file)
}

func emptyState() model.ReadingProjectState {
	return model.ReadingProjectState{
		OpenFiles: []string{},
		ScrollTop: map[string]int{},
	}
}

func cloneState(state model.ReadingProjectState) model.ReadingProjectState {
	out := emptyState()
	out.ActiveFile = state.ActiveFile
	out.UpdatedAt = state.UpdatedAt
	if len(state.OpenFiles) > 0 {
		out.OpenFiles = append(out.OpenFiles, state.OpenFiles...)
	}
	for _, path := range out.OpenFiles {
		if value, ok := state.ScrollTop[path]; ok {
			out.ScrollTop[path] = value
		}
	}
	return out
}

func sanitize(state model.ReadingProjectState) model.ReadingProjectState {
	out := emptyState()
	seen := make(map[string]bool, len(state.OpenFiles))
	for _, path := range state.OpenFiles {
		path = strings.TrimSpace(path)
		if path == "" || len(path) > 2048 || seen[path] {
			continue
		}
		seen[path] = true
		out.OpenFiles = append(out.OpenFiles, path)
		if len(out.OpenFiles) >= maxOpenFiles {
			break
		}
	}
	active := strings.TrimSpace(state.ActiveFile)
	if seen[active] {
		out.ActiveFile = active
	} else if len(out.OpenFiles) > 0 {
		out.ActiveFile = out.OpenFiles[len(out.OpenFiles)-1]
	}
	for _, path := range out.OpenFiles {
		value, ok := state.ScrollTop[path]
		if !ok || value <= 0 {
			continue
		}
		if value > maxScrollTop {
			value = maxScrollTop
		}
		out.ScrollTop[path] = value
	}
	return out
}
