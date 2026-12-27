package handlers

import (
	"net/http"

	"github.com/gin-gonic/gin"
)

// Response helpers for standardized HTTP responses within the handlers package.
// Use these incrementally when touching a handler — do not mass-replace existing c.JSON calls.

func respondNotFound(c *gin.Context, msg string) { c.JSON(http.StatusNotFound, gin.H{"error": msg}) }
func respondInternalError(c *gin.Context, msg string) {
	c.JSON(http.StatusInternalServerError, gin.H{"error": msg})
}
