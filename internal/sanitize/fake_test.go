package sanitize

import (
	"testing"
	"unicode/utf8"

	"github.com/stretchr/testify/require"
)

func TestFakeTextHasAboutTheSameLength(t *testing.T) {
	require.Empty(t, fakeText(1, 0))
	for _, n := range []int{1, 12, 300, 5000} {
		got := fakeText(7, n)
		require.InDelta(t, n, utf8.RuneCountInString(got), float64(n)/10+1)
		require.Equal(t, got, fakeText(7, n), "same seed, same text")
	}
	require.NotEqual(t, fakeText(1, 300), fakeText(2, 300))
}

func TestFakePersonIsNeverARealOne(t *testing.T) {
	first, last := fakePerson(1, newPersonal())
	p := newPersonal()
	p.add(first, last, "x", "x@shelter.org", "")
	f2, l2 := fakePerson(1, p)
	require.False(t, p.in(f2+" "+l2))
}
