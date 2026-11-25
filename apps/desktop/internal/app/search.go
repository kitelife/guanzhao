package app

import (
	"math"
	"sort"
	"strings"
	"unicode"
)

// estimateTokens roughly estimates tokens: CJK chars count as 1 token, others as 1 per 4 chars.
func estimateTokens(text string) int {
	cjk, other := 0, 0
	for _, r := range text {
		if isCJK(r) {
			cjk++
		} else {
			other++
		}
	}
	return cjk + (other+3)/4
}

func isCJK(r rune) bool {
	return (r >= 0x3400 && r <= 0x9fff) || (r >= 0xf900 && r <= 0xfaff)
}

// segmentTokens splits text into search tokens: Latin words by [\p{L}\p{N}_]+, plus CJK
// bigrams.
func segmentTokens(text string) []string {
	out := make([]string, 0, 64)
	var word strings.Builder
	flushWord := func() {
		if word.Len() > 0 {
			out = append(out, strings.ToLower(word.String()))
			word.Reset()
		}
	}
	var run []rune
	flushRun := func() {
		if len(run) == 0 {
			return
		}
		if len(run) == 1 {
			out = append(out, string(run))
		}
		for i := 0; i+1 < len(run); i++ {
			out = append(out, string(run[i:i+2]))
		}
		run = run[:0]
	}
	for _, r := range text {
		switch {
		case isCJK(r):
			flushWord()
			run = append(run, r)
		case unicode.IsLetter(r) || unicode.IsDigit(r) || r == '_':
			flushRun()
			word.WriteRune(unicode.ToLower(r))
		default:
			flushWord()
			flushRun()
		}
	}
	flushWord()
	flushRun()
	return out
}

// tokenizeQuery expands a query: Latin words (>=2 chars) plus CJK bigrams, at most 32.
func tokenizeQuery(query string) []string {
	seen := map[string]bool{}
	out := []string{}
	for _, token := range segmentTokens(query) {
		if token == "" || seen[token] {
			continue
		}
		if !hasCJK(token) && len([]rune(token)) < 2 {
			continue
		}
		seen[token] = true
		out = append(out, token)
		if len(out) >= 32 {
			break
		}
	}
	return out
}

func hasCJK(s string) bool {
	for _, r := range s {
		if isCJK(r) {
			return true
		}
	}
	return false
}

// Search is hybrid lexical retrieval: BM25 plus a boost for symbol-name hits.
func (x *Index) Search(query string, k int) []SearchHit {
	if k <= 0 {
		k = 8
	}
	tokens := tokenizeQuery(query)
	x.mu.RLock()
	defer x.mu.RUnlock()
	if len(tokens) == 0 {
		if strings.TrimSpace(query) == "" {
			return nil
		}
		return nil
	}
	chunks := len(x.chunks)
	if chunks == 0 {
		return nil
	}
	avgLen := 1.0
	if chunks > 0 {
		avgLen = float64(x.totalTokens) / float64(chunks)
		if avgLen <= 0 {
			avgLen = 1
		}
	}
	const k1, b = 1.2, 0.75
	scores := map[int64]float64{}
	for _, token := range tokens {
		bucket := x.inv[token]
		if len(bucket) == 0 {
			continue
		}
		df := float64(len(bucket))
		idf := math.Log(1 + (float64(chunks)-df+0.5)/(df+0.5))
		for id, tf := range bucket {
			dl := float64(x.docLen[id])
			if dl <= 0 {
				dl = 1
			}
			denom := float64(tf) + k1*(1-b+b*dl/avgLen)
			scores[id] += idf * (float64(tf) * (k1 + 1)) / denom
		}
	}
	// Extra boost for exact or prefix symbol-name hits
	lowerQuery := strings.ToLower(strings.TrimSpace(query))
	for name, ids := range x.names {
		boost := 0.0
		if name == lowerQuery {
			boost = 6
		} else if len(lowerQuery) >= 2 && (strings.HasPrefix(name, lowerQuery) || strings.Contains(name, lowerQuery)) {
			boost = 2
		}
		if boost == 0 {
			continue
		}
		for id := range ids {
			if _, ok := x.chunks[id]; ok {
				scores[id] += boost
			}
		}
	}
	type scored struct {
		id    int64
		score float64
	}
	ranked := make([]scored, 0, len(scores))
	for id, score := range scores {
		if score > 0 {
			ranked = append(ranked, scored{id: id, score: score})
		}
	}
	sort.Slice(ranked, func(i, j int) bool { return ranked[i].score > ranked[j].score })
	if len(ranked) > k {
		ranked = ranked[:k]
	}
	hits := make([]SearchHit, 0, len(ranked))
	for _, item := range ranked {
		if hit := x.hitLocked(item.id, tokens, item.score, "fts"); hit != nil {
			hits = append(hits, *hit)
		}
	}
	return hits
}

func (x *Index) hitLocked(id int64, tokens []string, score float64, source string) *SearchHit {
	chunk, ok := x.chunks[id]
	if !ok {
		return nil
	}
	return &SearchHit{
		ChunkID: chunk.ID, Path: chunk.Path, Name: chunk.Name, Signature: chunk.Signature,
		StartLine: chunk.StartLine, EndLine: chunk.EndLine,
		Snippet: snippetOf(chunk.Content, tokens, 6), Score: score, Source: source,
	}
}

func snippetOf(content string, tokens []string, maxLines int) string {
	lines := strings.Split(content, "\n")
	if len(tokens) == 0 {
		if len(lines) > maxLines {
			lines = lines[:maxLines]
		}
		return strings.Join(lines, "\n")
	}
	start := 0
	for i, line := range lines {
		lower := strings.ToLower(line)
		hit := false
		for _, token := range tokens {
			if strings.Contains(lower, strings.ToLower(token)) {
				hit = true
				break
			}
		}
		if hit {
			start = i - 1
			if start < 0 {
				start = 0
			}
			break
		}
	}
	end := start + maxLines
	if end > len(lines) {
		end = len(lines)
	}
	return strings.Join(lines[start:end], "\n")
}

// symbolsInFile returns the file's symbols sorted by line number.
func (x *Index) symbolsInFile(relPath string) []indexSymbol {
	x.mu.RLock()
	defer x.mu.RUnlock()
	out := []indexSymbol{}
	for _, s := range x.symbols {
		if s.Path == relPath {
			out = append(out, s)
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].StartLine < out[j].StartLine })
	return out
}

// allSymbols returns all symbols (including nested ones).
func (x *Index) allSymbols() []indexSymbol {
	x.mu.RLock()
	defer x.mu.RUnlock()
	out := make([]indexSymbol, 0, len(x.symbols))
	for _, s := range x.symbols {
		out = append(out, s)
	}
	return out
}

// countMentions counts the chunks that mention the symbol name.
func (x *Index) countMentions(name string) int {
	lower := strings.ToLower(name)
	x.mu.RLock()
	defer x.mu.RUnlock()
	best := 0
	for _, token := range tokenizeQuery(name) {
		if token != lower && token != name {
			continue
		}
		if count := len(x.inv[token]); count > best {
			best = count
		}
	}
	return best
}

// BuildRepoMap produces a project structure summary (signature level, sorted by reference
// count plus query relevance).
func (x *Index) BuildRepoMap(budget int, focusQuery string) string {
	symbols := x.allSymbols()
	if len(symbols) == 0 {
		return "（项目尚无符号索引）"
	}
	focusTokens := tokenizeQuery(focusQuery)
	classLike := map[string]bool{"class": true, "interface": true, "struct": true, "enum": true}
	type ranked struct {
		indexSymbol
		score    int
		focusHit bool
	}
	list := make([]ranked, 0, len(symbols))
	for _, s := range symbols {
		hay := strings.ToLower(s.Name + " " + s.Signature)
		focus := false
		for _, token := range focusTokens {
			if strings.Contains(hay, token) {
				focus = true
				break
			}
		}
		list = append(list, ranked{indexSymbol: s, focusHit: focus})
	}
	sort.SliceStable(list, func(i, j int) bool {
		if list[i].focusHit != list[j].focusHit {
			return list[i].focusHit
		}
		return classLike[list[i].Kind] && !classLike[list[j].Kind]
	})
	lookups := 0
	cache := map[string]int{}
	for i := range list {
		name := list[i].Name
		if len([]rune(name)) < 3 {
			continue
		}
		mentions, ok := cache[name]
		if !ok {
			if lookups >= 240 {
				mentions = 0
			} else {
				lookups++
				mentions = x.countMentions(name)
			}
			cache[name] = mentions
		}
		score := mentions
		if score > 20 {
			score = 20
		}
		if list[i].focusHit {
			score += 8
		}
		if classLike[list[i].Kind] {
			score += 2
		}
		list[i].score = score
	}
	sort.SliceStable(list, func(i, j int) bool { return list[i].score > list[j].score })

	byFile := map[string][]ranked{}
	order := []string{}
	for _, item := range list {
		if len(byFile) >= 60 && byFile[item.Path] == nil {
			continue
		}
		if len(byFile[item.Path]) >= 12 {
			continue
		}
		if byFile[item.Path] == nil {
			order = append(order, item.Path)
		}
		byFile[item.Path] = append(byFile[item.Path], item)
	}
	out := []string{"## 项目结构摘要（Repo Map，仅签名）"}
	used := estimateTokens(out[0])
	for _, file := range order {
		lines := []string{file + ":"}
		for _, item := range byFile[file] {
			lines = append(lines, "  - ["+item.Kind+"] "+item.Signature+" (L"+itoa(item.StartLine+1)+")")
		}
		block := strings.Join(lines, "\n")
		cost := estimateTokens(block)
		if used+cost > budget {
			out = append(out, "…（Repo Map 已达预算，其余文件省略）")
			break
		}
		used += cost
		out = append(out, block)
	}
	return strings.Join(out, "\n")
}
