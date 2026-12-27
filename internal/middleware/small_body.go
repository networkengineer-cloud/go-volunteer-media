package middleware

import (
	"bytes"
	"errors"
	"io"
	"net/http"
	"os"
	"time"

	"github.com/gin-gonic/gin"
)

const maxSmallBody = 64 * 1024

// smallBodyTimeout is a variable for tests.
var smallBodyTimeout = 15 * time.Second

// SmallBody reads the whole request body before the next handler runs, and
// refuses one that is over 64 KiB or takes too long to arrive. It is for routes
// that anyone can call without signing in and that expect a few hundred bytes:
// the server has no limit of its own on reading a body, since a video may take
// long to upload, so a stranger could hold connections open.
func SmallBody() gin.HandlerFunc {
	return func(c *gin.Context) {
		if c.Request.Body == nil {
			c.Next()
			return
		}
		// Not supported by the recorders used in tests, where nothing is slow.
		conn := http.NewResponseController(c.Writer)
		_ = conn.SetReadDeadline(time.Now().Add(smallBodyTimeout))
		body, err := io.ReadAll(io.LimitReader(c.Request.Body, maxSmallBody+1))
		if errors.Is(err, os.ErrDeadlineExceeded) {
			c.Header("Connection", "close")
			c.AbortWithStatusJSON(http.StatusRequestTimeout, gin.H{"error": "The request took too long to arrive"})
			return
		}
		_ = conn.SetReadDeadline(time.Time{})
		if err != nil || len(body) > maxSmallBody {
			c.AbortWithStatusJSON(http.StatusRequestEntityTooLarge, gin.H{"error": "Request body too large"})
			return
		}
		c.Request.Body = io.NopCloser(bytes.NewReader(body))
		c.Next()
	}
}
