package auth

import (
	"errors"
	"fmt"
	"os"
	"strings"
	"sync"
	"time"

	"github.com/golang-jwt/jwt/v5"
	"golang.org/x/crypto/bcrypt"
)

// checkSecretEntropy performs basic entropy checks on the JWT secret
func checkSecretEntropy(secret string) error {
	// Check for common weak patterns
	if strings.Repeat("1", 32) == secret[:32] {
		return errors.New("JWT_SECRET appears to be all the same character - insufficient entropy")
	}

	// Check if it's sequential or repeated characters
	hasVariety := false
	charMap := make(map[rune]int)
	for _, char := range secret {
		charMap[char]++
		if len(charMap) > 10 {
			hasVariety = true
			break
		}
	}

	if !hasVariety && len(secret) >= 32 {
		return errors.New("JWT_SECRET has insufficient character variety - use a cryptographically random secret")
	}

	// Warn if it looks like a default value
	lowerSecret := strings.ToLower(secret)
	if strings.Contains(lowerSecret, "change") ||
		strings.Contains(lowerSecret, "example") ||
		strings.Contains(lowerSecret, "test") ||
		strings.Contains(lowerSecret, "default") {
		return errors.New("JWT_SECRET appears to be a default/example value - use a secure random secret")
	}

	return nil
}

// CheckJWTSecret loads JWT_SECRET on its first call, and says what is wrong with
// it if it can't be used.
func CheckJWTSecret() error {
	_, err := getJWTSecret()
	return err
}

// loadJWTSecret reads the JWT secret from the environment and validates it.
func loadJWTSecret() ([]byte, error) {
	secret := os.Getenv("JWT_SECRET")
	if secret == "" {
		return nil, errors.New("JWT_SECRET environment variable is required")
	}
	if len(secret) < 32 {
		return nil, errors.New("JWT_SECRET must be at least 32 characters long for security")
	}
	if err := checkSecretEntropy(secret); err != nil {
		return nil, fmt.Errorf("JWT_SECRET validation failed: %w. Generate a secure secret with: openssl rand -base64 32", err)
	}
	return []byte(secret), nil
}

// getJWTSecret returns the JWT secret, loading it if necessary
var getJWTSecret = sync.OnceValues(loadJWTSecret)

// Claims represents JWT claims
type Claims struct {
	UserID  uint `json:"user_id"`
	IsAdmin bool `json:"is_admin"`
	// TokenVersion is models.User.TokenVersion when the token was issued.
	TokenVersion uint `json:"token_version,omitempty"`
	jwt.RegisteredClaims
}

// HashPassword hashes a password using bcrypt
func HashPassword(password string) (string, error) {
	bytes, err := bcrypt.GenerateFromPassword([]byte(password), bcrypt.DefaultCost)
	return string(bytes), err
}

// CheckPassword compares a hashed password with a plain text password
func CheckPassword(hashedPassword, password string) error {
	return bcrypt.CompareHashAndPassword([]byte(hashedPassword), []byte(password))
}

// GenerateToken generates a JWT token for a user. tokenVersion is the user's
// current models.User.TokenVersion.
func GenerateToken(userID uint, isAdmin bool, tokenVersion uint) (string, error) {
	secret, err := getJWTSecret()
	if err != nil {
		return "", err
	}

	claims := Claims{
		UserID:       userID,
		IsAdmin:      isAdmin,
		TokenVersion: tokenVersion,
		RegisteredClaims: jwt.RegisteredClaims{
			ExpiresAt: jwt.NewNumericDate(time.Now().Add(24 * time.Hour)),
			IssuedAt:  jwt.NewNumericDate(time.Now()),
		},
	}

	token := jwt.NewWithClaims(jwt.SigningMethodHS256, claims)
	return token.SignedString(secret)
}

// ValidateToken validates a JWT token and returns the claims
func ValidateToken(tokenString string) (*Claims, error) {
	secret, err := getJWTSecret()
	if err != nil {
		return nil, err
	}

	token, err := jwt.ParseWithClaims(tokenString, &Claims{}, func(token *jwt.Token) (interface{}, error) {
		if _, ok := token.Method.(*jwt.SigningMethodHMAC); !ok {
			return nil, errors.New("unexpected signing method")
		}
		return secret, nil
	})

	if err != nil {
		return nil, err
	}

	if claims, ok := token.Claims.(*Claims); ok && token.Valid {
		return claims, nil
	}

	return nil, errors.New("invalid token")
}
