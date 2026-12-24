package storage

import (
	"context"
	"errors"
	"fmt"
	"io"
	"path"
	"strings"

	"github.com/Azure/azure-sdk-for-go/sdk/azcore/to"
	"github.com/Azure/azure-sdk-for-go/sdk/storage/azblob"
	"github.com/Azure/azure-sdk-for-go/sdk/storage/azblob/blob"
	"github.com/Azure/azure-sdk-for-go/sdk/storage/azblob/bloberror"
	"github.com/Azure/azure-sdk-for-go/sdk/storage/azblob/blockblob"
	"github.com/Azure/azure-sdk-for-go/sdk/storage/azblob/container"
	"github.com/google/uuid"
	"go.opentelemetry.io/otel/attribute"
	"go.opentelemetry.io/otel/trace"

	"github.com/networkengineer-cloud/go-volunteer-media/internal/telemetry"
)

// AzureBlobProvider implements the Provider interface using Azure Blob Storage
type AzureBlobProvider struct {
	client        *azblob.Client
	containerName string
	baseURL       string
}

var tracer = telemetry.Tracer("internal/storage/azure")

// mapBlobError translates an Azure blob-storage error into the generic
// ErrNotFound sentinel only when Azure actually reports the blob as missing.
// Any other failure (auth, throttling, network) is returned as-is instead of
// being collapsed to ErrNotFound — callers translate ErrNotFound into an
// HTTP 404, and a real storage error surfacing as "not found" would hide the
// true cause from both the caller and (now that these call sites are traced)
// from anyone cross-referencing the span's recorded error against the
// response the user actually saw.
func mapBlobError(err error) error {
	if bloberror.HasCode(err, bloberror.BlobNotFound) {
		return ErrNotFound
	}
	return fmt.Errorf("azure blob storage error: %w", err)
}

// isCanceled reports whether a failure is down to the caller abandoning the
// request: err wraps context.Canceled, or ctx was cancelled and the SDK
// returned an error of its own that does not wrap it. DeadlineExceeded is
// deliberately excluded; a timeout is a real failure.
func isCanceled(ctx context.Context, err error) bool {
	return errors.Is(err, context.Canceled) || errors.Is(ctx.Err(), context.Canceled)
}

// failBlob maps err and returns it, collapsing the record-then-map pair
// repeated at every blob-storage error path in this file. Two results are
// returned without being recorded as a span error, which is reserved for
// the mapped error cases that represent a real storage problem (auth,
// network, throttling, timeouts):
//
//   - "blob not found" is expected, routine traffic (e.g. a request for an
//     already-deleted image); callers translate it into a plain 404.
//   - cancellation (see isCanceled) means the caller, in practice the HTTP
//     client that hung up mid-download, abandoned the request. The %w
//     wrapping in mapBlobError keeps errors.Is(err, context.Canceled) true
//     for callers.
func failBlob(ctx context.Context, span trace.Span, err error, msg string) error {
	mapped := mapBlobError(err)
	if errors.Is(mapped, ErrNotFound) || isCanceled(ctx, err) {
		return mapped
	}
	telemetry.RecordError(span, mapped, msg)
	return mapped
}

// readBlob reads a downloaded blob body to the end. A read that fails
// because the caller cancelled is returned without being recorded as a span
// error, matching failBlob.
func readBlob(ctx context.Context, span trace.Span, body io.Reader) ([]byte, error) {
	data, err := io.ReadAll(body)
	if err == nil {
		return data, nil
	}
	wrapped := fmt.Errorf("failed to read blob data: %w", err)
	if isCanceled(ctx, err) {
		return nil, wrapped
	}
	return nil, telemetry.Fail(span, wrapped, "read failed")
}

// NewAzureBlobProvider creates a new Azure Blob Storage provider
func NewAzureBlobProvider(accountName, accountKey, containerName, endpoint string, useManagedID bool) (*AzureBlobProvider, error) {
	var client *azblob.Client

	// Determine endpoint URL
	var serviceURL string
	if endpoint != "" {
		// Use custom endpoint (e.g., Azurite for local testing)
		serviceURL = endpoint
	} else {
		// Use standard Azure endpoint
		serviceURL = fmt.Sprintf("https://%s.blob.core.windows.net/", accountName)
	}

	// Create client based on authentication method
	if useManagedID {
		// TODO: Implement Managed Identity authentication
		// This requires Azure Identity SDK
		return nil, fmt.Errorf("managed identity authentication not yet implemented")
	}

	// Use shared key credential
	credential, err := azblob.NewSharedKeyCredential(accountName, accountKey)
	if err != nil {
		return nil, fmt.Errorf("failed to create Azure credential: %w", err)
	}

	client, err = azblob.NewClientWithSharedKeyCredential(serviceURL, credential, nil)
	if err != nil {
		return nil, fmt.Errorf("failed to create Azure blob client: %w", err)
	}

	provider := &AzureBlobProvider{
		client:        client,
		containerName: containerName,
		baseURL:       fmt.Sprintf("%s%s", serviceURL, containerName),
	}

	// Ensure container exists
	if err := provider.ensureContainer(context.Background()); err != nil {
		return nil, fmt.Errorf("failed to ensure container exists: %w", err)
	}

	return provider, nil
}

// Name returns the name of this storage provider
func (a *AzureBlobProvider) Name() string {
	return "azure"
}

// ensureContainer creates the container if it doesn't exist
func (a *AzureBlobProvider) ensureContainer(ctx context.Context) error {
	containerClient := a.client.ServiceClient().NewContainerClient(a.containerName)

	// Try to create container with private access (no public access - default when Access is nil)
	_, err := containerClient.Create(ctx, &container.CreateOptions{
		Access: nil, // nil = private container (no public access)
	})

	if err != nil {
		// Check if the error message contains "ContainerAlreadyExists"
		// This is the standard Azure error code when container exists
		errMsg := err.Error()
		if strings.Contains(errMsg, "ContainerAlreadyExists") || strings.Contains(errMsg, "The specified container already exists") {
			// Container exists, this is fine
			return nil
		}
		// Real error (permission denied, network failure, etc.)
		return fmt.Errorf("failed to create container: %w", err)
	}

	return nil
}

// newMediaBlob names a new image or video: images/animals/{uuid}{ext}
func (a *AzureBlobProvider) newMediaBlob(mimeType string) (identifier, extension string, client *blockblob.Client) {
	identifier = uuid.New().String()
	extension = ".jpg"
	switch mimeType {
	case "image/png":
		extension = ".png"
	case "image/gif":
		extension = ".gif"
	case "image/webp":
		extension = ".webp"
	case "video/mp4":
		extension = ".mp4"
	case "video/quicktime":
		extension = ".mov"
	}
	return identifier, extension, a.blobClient(path.Join("images", "animals", identifier+extension))
}

func (a *AzureBlobProvider) blobClient(blobPath string) *blockblob.Client {
	return a.client.ServiceClient().NewContainerClient(a.containerName).NewBlockBlobClient(blobPath)
}

func blobMetadata(metadata map[string]string) map[string]*string {
	m := make(map[string]*string, len(metadata))
	for k, v := range metadata {
		m[k] = &v
	}
	return m
}

// UploadVideo uploads a video to Azure Blob Storage in blocks, as it is read
func (a *AzureBlobProvider) UploadVideo(ctx context.Context, body io.Reader, mimeType string, metadata map[string]string) (identifier, extension string, err error) {
	ctx, span := tracer.Start(ctx, "storage.azure.upload_video", trace.WithAttributes(
		attribute.String("blob.mime_type", mimeType),
	))
	defer span.End()

	identifier, extension, client := a.newMediaBlob(mimeType)
	_, err = client.UploadStream(ctx, body, &blockblob.UploadStreamOptions{
		BlockSize:   4 << 20,
		Concurrency: 2,
		HTTPHeaders: &blob.HTTPHeaders{BlobContentType: &mimeType},
		Metadata:    blobMetadata(metadata),
	})
	if err != nil {
		return "", "", telemetry.Fail(span, fmt.Errorf("failed to upload video to Azure: %w", err), "upload failed")
	}
	return identifier, extension, nil
}

// UploadImage uploads an image to Azure Blob Storage
func (a *AzureBlobProvider) UploadImage(ctx context.Context, data []byte, mimeType string, metadata map[string]string) (url, identifier, extension string, err error) {
	ctx, span := tracer.Start(ctx, "storage.azure.upload_image", trace.WithAttributes(
		attribute.String("blob.mime_type", mimeType),
		attribute.Int("blob.size_bytes", len(data)),
	))
	defer span.End()

	imageUUID, ext, blockBlobClient := a.newMediaBlob(mimeType)

	// Prepare options with content type and metadata
	uploadOptions := &azblob.UploadBufferOptions{
		HTTPHeaders: &blob.HTTPHeaders{
			BlobContentType: &mimeType,
		},
		Metadata: blobMetadata(metadata),
	}

	// Upload the data
	_, err = blockBlobClient.UploadBuffer(ctx, data, uploadOptions)
	if err != nil {
		return "", "", "", telemetry.Fail(span, fmt.Errorf("failed to upload image to Azure: %w", err), "upload failed")
	}

	// Generate API-proxied URL (not direct blob URL)
	// This avoids 409 errors when public access is disabled on the storage account
	url = fmt.Sprintf("/api/images/%s", imageUUID)

	return url, imageUUID, ext, nil
}

// UploadDocument uploads a document to Azure Blob Storage
func (a *AzureBlobProvider) UploadDocument(ctx context.Context, data []byte, mimeType, filename string) (url, identifier, extension string, err error) {
	ctx, span := tracer.Start(ctx, "storage.azure.upload_document", trace.WithAttributes(
		attribute.String("blob.mime_type", mimeType),
		attribute.Int("blob.size_bytes", len(data)),
	))
	defer span.End()

	// Generate unique identifier
	docUUID := uuid.New().String()

	// Determine file extension from filename
	ext := path.Ext(filename)
	if ext == "" {
		// Fallback based on MIME type
		switch mimeType {
		case "application/pdf":
			ext = ".pdf"
		case "application/vnd.openxmlformats-officedocument.wordprocessingml.document":
			ext = ".docx"
		default:
			ext = ".bin"
		}
	}

	// Construct blob path: documents/protocols/{uuid}{ext}
	blobPath := path.Join("documents", "protocols", docUUID+ext)

	// Upload to Azure Blob Storage
	blockBlobClient := a.client.ServiceClient().NewContainerClient(a.containerName).NewBlockBlobClient(blobPath)

	// Prepare filename metadata
	filenameValue := filename

	// Prepare options with content type
	uploadOptions := &azblob.UploadBufferOptions{
		HTTPHeaders: &blob.HTTPHeaders{
			BlobContentType:        &mimeType,
			BlobContentDisposition: to.Ptr(fmt.Sprintf("inline; filename=\"%s\"", filename)),
		},
		Metadata: map[string]*string{
			"filename": &filenameValue,
		},
	}

	// Upload the data
	_, err = blockBlobClient.UploadBuffer(ctx, data, uploadOptions)
	if err != nil {
		return "", "", "", telemetry.Fail(span, fmt.Errorf("failed to upload document to Azure: %w", err), "upload failed")
	}

	// Generate API-proxied URL (not direct blob URL)
	// This avoids 409 errors when public access is disabled on the storage account
	url = fmt.Sprintf("/api/documents/%s", docUUID)

	return url, docUUID, ext, nil
}

// getBlob downloads the blob at pathPrefix/identifier and returns its bytes
// and content type, under a span named spanName.
func (a *AzureBlobProvider) getBlob(ctx context.Context, spanName, pathPrefix, identifier string) (data []byte, mimeType string, err error) {
	ctx, span := tracer.Start(ctx, spanName)
	defer span.End()

	// Construct blob path using identifier with extension
	blobPath := path.Join(pathPrefix, identifier)
	blockBlobClient := a.client.ServiceClient().NewContainerClient(a.containerName).NewBlockBlobClient(blobPath)

	// Download blob
	downloadResponse, err := blockBlobClient.DownloadStream(ctx, nil)
	if err != nil {
		return nil, "", failBlob(ctx, span, err, "download failed")
	}
	defer func() { _ = downloadResponse.Body.Close() }()

	// Read all data
	data, err = readBlob(ctx, span, downloadResponse.Body)
	if err != nil {
		return nil, "", err
	}

	// Get content type
	contentType := ""
	if downloadResponse.ContentType != nil {
		contentType = *downloadResponse.ContentType
	}

	return data, contentType, nil
}

// deleteBlob deletes the blob at pathPrefix/identifier under a span named
// spanName. Shared by DeleteImage and DeleteDocument, which differ only in
// span name and path prefix.
func (a *AzureBlobProvider) deleteBlob(ctx context.Context, spanName, pathPrefix, identifier string) error {
	ctx, span := tracer.Start(ctx, spanName)
	defer span.End()

	// Construct blob path using identifier with extension
	blobPath := path.Join(pathPrefix, identifier)
	blockBlobClient := a.client.ServiceClient().NewContainerClient(a.containerName).NewBlockBlobClient(blobPath)

	// Try to delete
	if _, err := blockBlobClient.Delete(ctx, nil); err != nil {
		return failBlob(ctx, span, err, "delete failed")
	}

	return nil
}

// OpenImage opens an image or video in Azure Blob Storage
// The identifier should include the file extension (e.g., "uuid.jpg")
func (a *AzureBlobProvider) OpenImage(ctx context.Context, identifier string) (*Blob, error) {
	spanCtx, span := tracer.Start(ctx, "storage.azure.open_image")
	defer span.End()

	client := a.blobClient(path.Join("images", "animals", identifier))
	response, err := client.DownloadStream(spanCtx, nil)
	if err != nil {
		return nil, failBlob(ctx, span, err, "download failed")
	}
	b := &Blob{}
	if response.ContentType != nil {
		b.ContentType = *response.ContentType
	}
	reader := &azureBlobReader{ctx: ctx, client: client, body: response.Body}
	if response.ContentLength != nil {
		reader.size = *response.ContentLength
	}
	b.ReadSeekCloser = reader
	return b, nil
}

// azureBlobReader reads a blob from wherever it was last told to seek to. It
// asks Azure for the rest of the blob from there, once something is read.
type azureBlobReader struct {
	ctx          context.Context
	client       *blockblob.Client
	size, offset int64
	body         io.ReadCloser // nil if the next read must open it
	bodyOffset   int64
}

func (r *azureBlobReader) Seek(offset int64, whence int) (int64, error) {
	switch whence {
	case io.SeekCurrent:
		offset += r.offset
	case io.SeekEnd:
		offset += r.size
	}
	if offset < 0 {
		return 0, errors.New("seek before the start of a blob")
	}
	r.offset = offset
	return offset, nil
}

func (r *azureBlobReader) Read(p []byte) (int, error) {
	if r.offset >= r.size {
		return 0, io.EOF
	}
	if r.body != nil && r.bodyOffset != r.offset {
		_ = r.Close()
	}
	if r.body == nil {
		response, err := r.client.DownloadStream(r.ctx, &blob.DownloadStreamOptions{Range: blob.HTTPRange{Offset: r.offset}})
		if err != nil {
			return 0, failBlob(r.ctx, trace.SpanFromContext(r.ctx), err, "download failed")
		}
		r.body, r.bodyOffset = response.Body, r.offset
	}
	n, err := r.body.Read(p)
	r.offset += int64(n)
	r.bodyOffset = r.offset
	if err != nil && !errors.Is(err, io.EOF) && !isCanceled(r.ctx, err) {
		telemetry.RecordError(trace.SpanFromContext(r.ctx), err, "read failed")
	}
	return n, err
}

func (r *azureBlobReader) Close() error {
	if r.body == nil {
		return nil
	}
	err := r.body.Close()
	r.body = nil
	return err
}

// GetDocument retrieves a document from Azure Blob Storage
// The identifier should include the file extension (e.g., "uuid.pdf")
func (a *AzureBlobProvider) GetDocument(ctx context.Context, identifier string) (data []byte, mimeType string, err error) {
	return a.getBlob(ctx, "storage.azure.get_document", path.Join("documents", "protocols"), identifier)
}

// DeleteImage deletes an image from Azure Blob Storage
// The identifier should include the file extension (e.g., "uuid.jpg")
func (a *AzureBlobProvider) DeleteImage(ctx context.Context, identifier string) error {
	return a.deleteBlob(ctx, "storage.azure.delete_image", path.Join("images", "animals"), identifier)
}

// DeleteDocument deletes a document from Azure Blob Storage
// The identifier should include the file extension (e.g., "uuid.pdf")
func (a *AzureBlobProvider) DeleteDocument(ctx context.Context, identifier string) error {
	return a.deleteBlob(ctx, "storage.azure.delete_document", path.Join("documents", "protocols"), identifier)
}

// GetImageURL returns the API URL for an image (proxied through the backend).
// We proxy all images through /api/images/:uuid to avoid 409 errors from Azure
// when public access is disabled on the storage account (which is the secure default).
// The identifier is the UUID (without extension) used to look up the image in the database.
func (a *AzureBlobProvider) GetImageURL(identifier string) string {
	// Extract just the UUID portion (strip any extension) for the API URL
	// The database lookup uses the /api/images/{uuid} URL format
	uuidOnly := identifier
	if ext := path.Ext(identifier); ext != "" {
		uuidOnly = identifier[:len(identifier)-len(ext)]
	}
	return fmt.Sprintf("/api/images/%s", uuidOnly)
}

// GetDocumentURL returns the API URL for a document (proxied through the backend).
// We proxy all documents through /api/documents/:uuid to avoid 409 errors from Azure
// when public access is disabled on the storage account (which is the secure default).
// The identifier is the UUID (without extension) used to look up the document in the database.
func (a *AzureBlobProvider) GetDocumentURL(identifier string) string {
	// Extract just the UUID portion (strip any extension) for the API URL
	uuidOnly := identifier
	if ext := path.Ext(identifier); ext != "" {
		uuidOnly = identifier[:len(identifier)-len(ext)]
	}
	return fmt.Sprintf("/api/documents/%s", uuidOnly)
}
