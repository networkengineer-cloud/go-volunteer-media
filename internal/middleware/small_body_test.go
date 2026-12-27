package middleware

import (
	"bufio"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestSmallBody(t *testing.T) {
	defer func(d time.Duration) { smallBodyTimeout = d }(smallBodyTimeout)
	smallBodyTimeout = 300 * time.Millisecond

	gin.SetMode(gin.TestMode)
	router := gin.New()
	router.POST("/", SmallBody(), func(c *gin.Context) {
		body, err := io.ReadAll(c.Request.Body)
		if err != nil || c.Request.Context().Err() != nil {
			c.Status(http.StatusInternalServerError)
			return
		}
		c.String(http.StatusOK, "%d", len(body))
	})
	server := httptest.NewServer(router)
	defer server.Close()

	for size, want := range map[int]int{0: http.StatusOK, 500: http.StatusOK, maxSmallBody: http.StatusOK, maxSmallBody + 1: http.StatusRequestEntityTooLarge} {
		resp, err := http.Post(server.URL, "application/json", strings.NewReader(strings.Repeat("x", size)))
		require.NoError(t, err)
		_ = resp.Body.Close()
		assert.Equal(t, want, resp.StatusCode, size)
	}

	conn, err := net.Dial("tcp", server.Listener.Addr().String())
	require.NoError(t, err)
	defer func() { _ = conn.Close() }()
	require.NoError(t, conn.SetDeadline(time.Now().Add(10*time.Second)))
	reader := bufio.NewReader(conn)

	// The limit is on one body, not on the connection: it can be used again
	// once the time has passed.
	for range 2 {
		_, err = fmt.Fprint(conn, "POST / HTTP/1.1\r\nHost: x\r\nContent-Length: 3\r\n\r\nabc")
		require.NoError(t, err)
		resp, err := http.ReadResponse(reader, nil)
		require.NoError(t, err)
		body, err := io.ReadAll(resp.Body)
		require.NoError(t, err)
		_ = resp.Body.Close()
		assert.Equal(t, "3", string(body))
		time.Sleep(2 * smallBodyTimeout)
	}

	// A body that never arrives gets an answer, and the connection is closed.
	_, err = fmt.Fprint(conn, "POST / HTTP/1.1\r\nHost: x\r\nContent-Length: 3\r\n\r\na")
	require.NoError(t, err)
	resp, err := http.ReadResponse(reader, nil)
	require.NoError(t, err)
	defer func() { _ = resp.Body.Close() }()
	assert.Equal(t, http.StatusRequestTimeout, resp.StatusCode)
	_, err = io.ReadAll(resp.Body)
	require.NoError(t, err)
	_, err = reader.ReadByte()
	assert.ErrorIs(t, err, io.EOF)
}
