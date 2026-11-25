package embedding

// clampBatch keeps embedding batches in the range accepted by the providers.
func clampBatch(n int) int {
	if n < 1 {
		return 32
	}
	if n > 128 {
		return 128
	}
	return n
}
