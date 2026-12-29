package sanitize

import (
	"testing"

	"github.com/stretchr/testify/require"
)

func TestPersonalFindsRealPeople(t *testing.T) {
	p := newPersonal()
	p.add("Dana", "O'Neil", "doneil", "Dana@Shelter.org", "(316) 555-7788")
	for _, s := range []string{
		"ask dana@shelter.org", "Dana O'Neil walked him", "DANA  O'NEIL", "Dana\nO'Neil's dog",
		"call 316-555-7788", "316.555.7788", "+1 3165557788", "(316) 555 7788.",
	} {
		require.True(t, p.in(s), s)
	}
	for _, s := range []string{
		"", "Dana the dog", "Jordana O'Neilson", "/api/images/31655577-8800-4000-8000-000000000000",
		"/api/images/a3165557-7880-4000-8000-000000000000",
	} {
		require.False(t, p.in(s), s)
	}
}

func TestPersonalIgnoresEmptyFields(t *testing.T) {
	p := newPersonal()
	p.add("", "", "", "", "")
	p.add("Sam", "", "sam", "sam@shelter.org", "")
	require.False(t, p.in("Same day, no phone"))
}

// Someone who signs in with an old address as their username.
func TestPersonalFindsUsernamesThatAreEmailAddresses(t *testing.T) {
	p := newPersonal()
	p.add("Sam", "", "sam@old.example", "sam@shelter.org", "")
	require.True(t, p.in("write to Sam@Old.example"))
}

// Numbers and addresses that belong to nobody: test accounts have them, and so
// does the sanitized copy.
func TestPersonalIgnoresExampleContacts(t *testing.T) {
	p := newPersonal()
	p.add("Test", "Account", "test", "volunteer3@example.com", "555-0103")
	require.False(t, p.in("volunteer3@example.com 555-0103"))
}

func TestPersonalFindsNumbersWithoutAreaCode(t *testing.T) {
	p := newPersonal()
	p.add("Dana", "O'Neil", "doneil", "dana@shelter.org", "1-316-555-7788")
	require.True(t, p.in("text 555-7788"))
	require.False(t, p.in("5557788 kibbles"))
}
