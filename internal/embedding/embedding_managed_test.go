package embedding

import (
	"math"
	"testing"
)

func TestTruncateNormalize(t *testing.T) {
	got := truncateNormalize([]float32{3, 4, 99}, 2)
	if len(got) != 2 {
		t.Fatalf("expected truncation to 2 dims, got %d", len(got))
	}
	if math.Abs(float64(got[0])-0.6) > 1e-6 || math.Abs(float64(got[1])-0.8) > 1e-6 {
		t.Fatalf("unexpected vector: %v", got)
	}

	got = truncateNormalize([]float32{0, 0, 0}, 0)
	if len(got) != 3 {
		t.Fatalf("expected 3 dims, got %d", len(got))
	}
	for i, value := range got {
		if value != 0 {
			t.Fatalf("dim %d should stay zero, got %v", i, value)
		}
	}

	got = truncateNormalize([]float32{1, 1}, 8)
	if math.Abs(float64(got[0])-0.70710678) > 1e-6 {
		t.Fatalf("expected unit vector, got %v", got)
	}
}
