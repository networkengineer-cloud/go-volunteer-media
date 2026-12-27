package email

import (
	"bytes"
	"io"
	"mime"
	"net/mail"
	"testing"
)

// TestBuildMessage_HeadersStayWhole parses the message the way a mail client
// would and checks that text from users can't add headers or a body.
func TestBuildMessage_HeadersStayWhole(t *testing.T) {
	const body = "<p>Hello</p>"
	for subject, want := range map[string]string{
		"Weekly update": "Weekly update",
		"Rex 🐕 är här":  "Rex 🐕 är här",
		"Hi\r\nBcc: victim@example.com\r\n\r\n<h1>Pay here</h1>": "Hi  Bcc: victim@example.com    <h1>Pay here</h1>",
		"Hi\nX-Evil: 1": "Hi X-Evil: 1",
	} {
		p := &SMTPProvider{FromEmail: "noreply@example.com", FromName: `Haws "Dogs"` + "\r\nX-Evil: 2"}
		msg, err := mail.ReadMessage(bytes.NewReader(p.buildMessage("to@example.com", subject, body)))
		if err != nil {
			t.Fatalf("subject %q: %v", subject, err)
		}
		if len(msg.Header) != 5 {
			t.Errorf("subject %q: headers %v, want only the five we set", subject, msg.Header)
		}
		got, err := new(mime.WordDecoder).DecodeHeader(msg.Header.Get("Subject"))
		if err != nil || got != want {
			t.Errorf("subject %q arrives as %q (%v), want %q", subject, got, err, want)
		}
		from, err := msg.Header.AddressList("From")
		if err != nil || len(from) != 1 || from[0].Address != "noreply@example.com" {
			t.Errorf("From = %v (%v)", from, err)
		}
		if b, _ := io.ReadAll(msg.Body); string(b) != body+"\r\n" {
			t.Errorf("subject %q: body %q, want %q", subject, b, body)
		}
	}
}
