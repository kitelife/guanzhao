package app

import (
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
)

const (
	notesDir     = ".guanzhao"
	notesFile    = "notes.json"
	notesVersion = 1
)

type NotesFile struct {
	Version int        `json:"version"`
	Notes   []CodeNote `json:"notes"`
}

// Notes is project-side persistence for notes/annotations (<project root>/.guanzhao/notes.json).
type Notes struct {
	mu     sync.Mutex
	root   string
	file   string
	notes  map[string]CodeNote
	onSave func()
}

func NewNotes(onSave func()) *Notes { return &Notes{notes: map[string]CodeNote{}, onSave: onSave} }

// Attach is called when a workspace is opened or switched.
func (n *Notes) Attach(root string) {
	n.mu.Lock()
	defer n.mu.Unlock()
	n.root = root
	n.notes = map[string]CodeNote{}
	if root == "" {
		n.file = ""
		return
	}
	n.file = filepath.Join(root, notesDir, notesFile)
	data, err := os.ReadFile(n.file)
	if err != nil {
		return
	}
	var parsed NotesFile
	if json.Unmarshal(data, &parsed) != nil {
		return
	}
	for _, note := range parsed.Notes {
		if note.ID == "" || note.Title == "" {
			continue
		}
		if note.Tags == nil {
			note.Tags = []string{}
		}
		n.notes[note.ID] = note
	}
}

// List returns notes (when relPath is non-empty, only anchored notes for that file),
// newest update first.
func (n *Notes) List(relPath string) ([]CodeNote, error) {
	n.mu.Lock()
	defer n.mu.Unlock()
	out := make([]CodeNote, 0, len(n.notes))
	for _, note := range n.notes {
		if relPath != "" && (note.Anchor == nil || note.Anchor.Path != relPath) {
			continue
		}
		out = append(out, note)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].UpdatedAt > out[j].UpdatedAt })
	return out, nil
}

func (n *Notes) Get(id string) (*CodeNote, error) {
	n.mu.Lock()
	defer n.mu.Unlock()
	note, ok := n.notes[id]
	if !ok {
		return nil, nil
	}
	return &note, nil
}

func (n *Notes) Create(input NoteCreateInput) (CodeNote, error) {
	n.mu.Lock()
	defer n.mu.Unlock()
	if err := n.assertWorkspace(); err != nil {
		return CodeNote{}, err
	}
	if strings.TrimSpace(input.Title) == "" {
		return CodeNote{}, errors.New("笔记标题不能为空")
	}
	now := time.Now().UnixMilli()
	note := CodeNote{
		ID:        newID(),
		Title:     input.Title,
		Body:      input.Body,
		Tags:      normalizeTags(input.Tags),
		Question:  input.Question,
		Answer:    input.Answer,
		CreatedAt: now,
		UpdatedAt: now,
	}
	if input.Anchor != nil {
		anchor, err := n.validateAnchor(*input.Anchor)
		if err != nil {
			return CodeNote{}, err
		}
		note.Anchor = &anchor
	}
	n.notes[note.ID] = note
	if err := n.persistLocked(); err != nil {
		return CodeNote{}, err
	}
	return note, nil
}

// Update modifies a note; a null Anchor removes the anchor.
func (n *Notes) Update(id string, patch NoteUpdateInput) (CodeNote, error) {
	n.mu.Lock()
	defer n.mu.Unlock()
	if err := n.assertWorkspace(); err != nil {
		return CodeNote{}, err
	}
	note, ok := n.notes[id]
	if !ok {
		return CodeNote{}, fmt.Errorf("笔记不存在: %s", id)
	}
	if len(patch.Anchor) > 0 {
		if string(patch.Anchor) == "null" {
			note.Anchor = nil
		} else {
			var anchor NoteAnchor
			if err := json.Unmarshal(patch.Anchor, &anchor); err != nil {
				return CodeNote{}, errors.New("笔记锚点格式错误")
			}
			valid, err := n.validateAnchor(anchor)
			if err != nil {
				return CodeNote{}, err
			}
			note.Anchor = &valid
		}
	}
	if patch.Title != nil {
		if strings.TrimSpace(*patch.Title) == "" {
			return CodeNote{}, errors.New("笔记标题不能为空")
		}
		note.Title = *patch.Title
	}
	if patch.Body != nil {
		note.Body = *patch.Body
	}
	if patch.Tags != nil {
		note.Tags = normalizeTags(patch.Tags)
	}
	if len(patch.Question) > 0 {
		note.Question = ""
		if string(patch.Question) != "null" {
			var text string
			if err := json.Unmarshal(patch.Question, &text); err != nil {
				return CodeNote{}, errors.New("笔记问题格式错误")
			}
			note.Question = text
		}
	}
	if len(patch.Answer) > 0 {
		note.Answer = ""
		if string(patch.Answer) != "null" {
			var text string
			if err := json.Unmarshal(patch.Answer, &text); err != nil {
				return CodeNote{}, errors.New("笔记回答格式错误")
			}
			note.Answer = text
		}
	}
	note.UpdatedAt = time.Now().UnixMilli()
	n.notes[id] = note
	if err := n.persistLocked(); err != nil {
		return CodeNote{}, err
	}
	return note, nil
}

func (n *Notes) Remove(id string) error {
	n.mu.Lock()
	defer n.mu.Unlock()
	if err := n.assertWorkspace(); err != nil {
		return err
	}
	if _, ok := n.notes[id]; !ok {
		return fmt.Errorf("笔记不存在: %s", id)
	}
	delete(n.notes, id)
	return n.persistLocked()
}

func (n *Notes) notesForRange(relPath string, startLine, endLine int) []CodeNote {
	n.mu.Lock()
	defer n.mu.Unlock()
	var out []CodeNote
	for _, note := range n.notes {
		if note.Anchor == nil || note.Anchor.Path != relPath {
			continue
		}
		if note.Anchor.StartLine <= endLine && startLine <= note.Anchor.EndLine {
			out = append(out, note)
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].UpdatedAt > out[j].UpdatedAt })
	return out
}

func (n *Notes) assertWorkspace() error {
	if n.root == "" || n.file == "" {
		return errors.New("工作区未打开，无法保存笔记")
	}
	return nil
}

func (n *Notes) validateAnchor(anchor NoteAnchor) (NoteAnchor, error) {
	if filepath.IsAbs(anchor.Path) || strings.Contains(anchor.Path, "..") {
		return NoteAnchor{}, errors.New("笔记锚点必须是项目内的相对路径: " + anchor.Path)
	}
	start := anchor.StartLine
	if start < 0 {
		start = 0
	}
	end := anchor.EndLine
	if end < start {
		end = start
	}
	return NoteAnchor{Path: anchor.Path, StartLine: start, EndLine: end}, nil
}

func (n *Notes) persistLocked() error {
	list := make([]CodeNote, 0, len(n.notes))
	for _, note := range n.notes {
		if note.Tags == nil {
			note.Tags = []string{}
		}
		list = append(list, note)
	}
	sort.Slice(list, func(i, j int) bool { return list[i].UpdatedAt > list[j].UpdatedAt })
	payload, err := json.MarshalIndent(NotesFile{Version: notesVersion, Notes: list}, "", "  ")
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(n.file), 0o755); err != nil {
		return err
	}
	tmp := n.file + ".tmp"
	if err := os.WriteFile(tmp, append(payload, '\n'), 0o644); err != nil {
		return err
	}
	if err := os.Rename(tmp, n.file); err != nil {
		return err
	}
	if n.onSave != nil {
		go n.onSave()
	}
	return nil
}

func normalizeTags(tags []string) []string {
	seen := map[string]bool{}
	out := []string{}
	for _, tag := range tags {
		tag = strings.TrimSpace(tag)
		if tag == "" || seen[tag] {
			continue
		}
		seen[tag] = true
		out = append(out, tag)
	}
	return out
}

func newID() string {
	buf := make([]byte, 16)
	if _, err := rand.Read(buf); err != nil {
		return fmt.Sprintf("%d", time.Now().UnixNano())
	}
	buf[6] = (buf[6] & 0x0f) | 0x40
	buf[8] = (buf[8] & 0x3f) | 0x80
	hexed := hex.EncodeToString(buf)
	return hexed[0:8] + "-" + hexed[8:12] + "-" + hexed[12:16] + "-" + hexed[16:20] + "-" + hexed[20:32]
}
