package sanitize

import (
	"regexp"
	"strings"
	"unicode"
	"unicode/utf8"
)

// personal knows the real people of the database: their email addresses, phone
// numbers and full names. First names alone are not in it, as dogs have them too.
type personal struct {
	names  map[string]bool // Folded
	emails map[string]bool // Folded
	phones map[string]bool // The last 7 digits
}

var (
	uuids = regexp.MustCompile(`(?i)\b[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}\b`)
	// With an area code, or without one but written like a phone number.
	phoneNumbers = regexp.MustCompile(
		`(?:\b|\()(?:1[\s.-]*\(?)?\d{3}\)?[\s.-]*\d{3}[\s.-]*\d{4}\b|\b\d{3}[\s.-]+\d{4}\b`)
	examplePhone = regexp.MustCompile(`^55501\d\d$`)
)

func newPersonal() *personal {
	return &personal{names: map[string]bool{}, emails: map[string]bool{}, phones: map[string]bool{}}
}

func (p *personal) add(first, last, username, email, phone string) {
	if first, last = fold(first), fold(last); first != "" && last != "" {
		p.names[first+" "+last] = true
	}
	// Other usernames are often ordinary words.
	for _, address := range []string{fold(email), fold(username)} {
		if strings.Contains(address, "@") && !strings.HasSuffix(address, "@example.com") {
			p.emails[address] = true
		}
	}
	if digits := localNumber(phone); digits != "" && !examplePhone.MatchString(digits) {
		p.phones[digits] = true
	}
}

// in reports whether text names or gives the contact details of a real person.
func (p *personal) in(text string) bool {
	text = fold(text)
	for address := range p.emails {
		if strings.Contains(text, address) {
			return true
		}
	}
	for name := range p.names {
		if containsWords(text, name) {
			return true
		}
	}
	for _, number := range phoneNumbers.FindAllString(uuids.ReplaceAllString(text, " "), -1) {
		if p.phones[localNumber(number)] {
			return true
		}
	}
	return false
}

// fold makes texts comparable that differ only in case, spacing or apostrophe.
func fold(s string) string {
	return strings.Join(strings.Fields(strings.ReplaceAll(strings.ToLower(s), "’", "'")), " ")
}

// localNumber returns the last 7 digits of a phone number, or nothing if it has fewer.
func localNumber(phone string) string {
	digits := strings.Map(func(r rune) rune {
		if r < '0' || r > '9' {
			return -1
		}
		return r
	}, phone)
	if len(digits) < 7 {
		return ""
	}
	return digits[len(digits)-7:]
}

// containsWords reports whether text has words, and not just as part of longer ones.
func containsWords(text, words string) bool {
	for from := 0; ; {
		i := strings.Index(text[from:], words)
		if i < 0 {
			return false
		}
		start, end := from+i, from+i+len(words)
		before, _ := utf8.DecodeLastRuneInString(text[:start])
		after, _ := utf8.DecodeRuneInString(text[end:])
		if !unicode.IsLetter(before) && !unicode.IsLetter(after) {
			return true
		}
		from = start + 1
	}
}
