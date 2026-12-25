package storage

import (
	"bytes"
	"context"
	"errors"
	"io"
	"os"

	"gorm.io/gorm"
)

// Provider name constants used across the application to identify storage backends.
const (
	ProviderPostgres = "postgres"
	ProviderAzure    = "azure"
)

var (
	// ErrNotFound is returned when a file is not found in storage
	ErrNotFound = errors.New("file not found in storage")
	// ErrInvalidProvider is returned when an unsupported storage provider is specified
	ErrInvalidProvider = errors.New("invalid storage provider")
)

// Blob is an open file in storage. Its content is read from storage as it is
// asked for, from wherever the last Seek left it.
type Blob struct {
	io.ReadSeekCloser
	ContentType string
}

type bytesBlob struct{ *bytes.Reader }

func (bytesBlob) Close() error { return nil }

// NewBlob returns a Blob for a file already in memory.
func NewBlob(data []byte, contentType string) *Blob {
	return &Blob{ReadSeekCloser: bytesBlob{bytes.NewReader(data)}, ContentType: contentType}
}

// Provider defines the interface for storage operations
// This abstraction allows switching between different storage backends (Postgres, Azure, S3, etc.)
type Provider interface {
	// Name returns the name of the storage provider (e.g., "postgres", "azure", "s3")
	Name() string

	// UploadImage uploads an image and returns its URL, identifier, and file extension
	// data: image binary data (already processed/resized)
	// mimeType: MIME type of the image (e.g., "image/jpeg")
	// metadata: additional metadata (width, height, caption, etc.)
	// Returns: public URL, internal identifier, and file extension (e.g., ".jpg")
	UploadImage(ctx context.Context, data []byte, mimeType string, metadata map[string]string) (url, identifier, extension string, err error)

	// UploadDocument uploads a document and returns its URL, identifier, and file extension
	// data: document binary data
	// mimeType: MIME type of the document (e.g., "application/pdf")
	// filename: original filename for proper Content-Disposition header
	// Returns: public URL, internal identifier, and file extension (e.g., ".pdf")
	UploadDocument(ctx context.Context, data []byte, mimeType, filename string) (url, identifier, extension string, err error)

	// UploadVideo stores a video as it is read from body, without holding it
	// in memory. OpenImage and DeleteImage work on videos too.
	UploadVideo(ctx context.Context, body io.Reader, mimeType string, metadata map[string]string) (identifier, extension string, err error)

	// OpenImage opens an image by its identifier (including extension if needed).
	// The caller closes it, before ctx ends.
	OpenImage(ctx context.Context, identifier string) (*Blob, error)

	// GetDocument retrieves a document by its identifier (including extension if needed)
	// Returns: binary data and MIME type
	GetDocument(ctx context.Context, identifier string) (data []byte, mimeType string, err error)

	// DeleteImage removes an image from storage
	DeleteImage(ctx context.Context, identifier string) error

	// DeleteDocument removes a document from storage
	DeleteDocument(ctx context.Context, identifier string) error

	// GetImageURL returns the public URL for an image given its identifier
	// This is used when the URL needs to be generated without fetching the file
	GetImageURL(identifier string) string

	// GetDocumentURL returns the public URL for a document given its identifier
	GetDocumentURL(identifier string) string
}

// Config holds storage provider configuration
type Config struct {
	// Provider specifies which storage backend to use ("postgres" or "azure")
	Provider string

	// Azure Blob Storage configuration
	AzureAccountName   string
	AzureAccountKey    string
	AzureContainerName string
	AzureEndpoint      string // Optional: for custom endpoints (e.g., Azurite local emulator)
	AzureUseManagedID  bool   // Use Azure Managed Identity instead of account key
}

// LoadConfig loads storage configuration from environment variables
func LoadConfig() Config {
	provider := os.Getenv("STORAGE_PROVIDER")
	if provider == "" {
		provider = "postgres" // Default to current behavior for backward compatibility
	}

	useManagedID := os.Getenv("AZURE_STORAGE_USE_MANAGED_IDENTITY") == "true"

	return Config{
		Provider:           provider,
		AzureAccountName:   os.Getenv("AZURE_STORAGE_ACCOUNT_NAME"),
		AzureAccountKey:    os.Getenv("AZURE_STORAGE_ACCOUNT_KEY"),
		AzureContainerName: os.Getenv("AZURE_STORAGE_CONTAINER_NAME"),
		AzureEndpoint:      os.Getenv("AZURE_STORAGE_ENDPOINT"),
		AzureUseManagedID:  useManagedID,
	}
}

// NewProvider creates a storage provider based on configuration
func NewProvider(config Config, db *gorm.DB) (Provider, error) {
	switch config.Provider {
	case "postgres":
		return NewPostgresProvider(db), nil
	case "azure":
		if config.AzureAccountName == "" || config.AzureContainerName == "" {
			return nil, errors.New("azure storage configuration incomplete: account name and container name required")
		}
		if !config.AzureUseManagedID && config.AzureAccountKey == "" {
			return nil, errors.New("azure storage configuration incomplete: account key required (or enable managed identity)")
		}
		return NewAzureBlobProvider(
			config.AzureAccountName,
			config.AzureAccountKey,
			config.AzureContainerName,
			config.AzureEndpoint,
			config.AzureUseManagedID,
		)
	default:
		return nil, ErrInvalidProvider
	}
}
