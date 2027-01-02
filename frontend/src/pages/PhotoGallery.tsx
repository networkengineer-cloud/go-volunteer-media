import React, { useEffect, useState, useCallback, useRef } from 'react';
import { useParams, Link } from 'react-router-dom';
import { animalsApi } from '../api/client';
import type { Animal, AnimalImage, AnimalVideo } from '../api/client';
import VideoUpload from '../components/VideoUpload';
import Modal from '../components/Modal';
import { useAuth } from '../hooks/useAuth';
import { useToast } from '../hooks/useToast';
import { useShellTitle } from '../hooks/useShellTitle';
import ConfirmDialog from '../components/ConfirmDialog';
import { useConfirmDialog } from '../hooks/useConfirmDialog';
import ImageEditor from '../components/ImageEditor';
import AnimalPage from '../components/newlook/animal/AnimalPage';
import { useNewLook } from '../hooks/useNewLook';
import './PhotoGallery.css';

const TodaysPhotoGallery: React.FC = () => {
  const { groupId, id } = useParams<{ groupId: string; id: string }>();
  const { isAdmin, user } = useAuth();
  const { showToast } = useToast();
  const [animal, setAnimal] = useState<Animal | null>(null);
  useShellTitle(animal?.name);
  const [images, setImages] = useState<AnimalImage[]>([]);
  const [videos, setVideos] = useState<AnimalVideo[]>([]);
  const [selectedVideo, setSelectedVideo] = useState<AnimalVideo | null>(null);
  const [showVideoUpload, setShowVideoUpload] = useState(false);
  const [pendingVideoFile, setPendingVideoFile] = useState<File | null>(null);
  const mediaInputRef = useRef<HTMLInputElement>(null);
  const [deletedImages, setDeletedImages] = useState<AnimalImage[]>([]);
  const [showDeleted, setShowDeleted] = useState(false);
  const [loading, setLoading] = useState(true);
  const [selectedPhoto, setSelectedPhoto] = useState<AnimalImage | null>(null);
  const [lightboxIndex, setLightboxIndex] = useState<number>(-1);
  const [showUploadModal, setShowUploadModal] = useState(false);
  const [uploadFile, setUploadFile] = useState<File | null>(null);
  const [uploadCaption, setUploadCaption] = useState('');
  const [uploading, setUploading] = useState(false);
  const [showImageEditor, setShowImageEditor] = useState(false);
  const [editingImageUrl, setEditingImageUrl] = useState<string>('');
  const [uploadPreviewUrl, setUploadPreviewUrl] = useState<string>('');
  const [previewWidth, setPreviewWidth] = useState<number | null>(null);
  const [previewHeight, setPreviewHeight] = useState<number | null>(null);
  const [settingProfile, setSettingProfile] = useState<number | null>(null);
  const { confirmDialog, openConfirmDialog, closeConfirmDialog } = useConfirmDialog();

  const loadData = useCallback(async (gId: number, animalId: number) => {
    try {
      const [animalRes, mediaRes, deletedRes] = await Promise.all([
        animalsApi.getById(gId, animalId),
        animalsApi.getMedia(gId, animalId),
        isAdmin ? animalsApi.getDeletedImages(gId) : Promise.resolve(undefined),
      ]);

      setAnimal(animalRes.data);
      setImages(mediaRes.data.images);
      setVideos(mediaRes.data.videos);

      if (isAdmin && deletedRes) {
        setDeletedImages(deletedRes.data.data ?? []);
      }
    } catch (error) {
      console.error('Failed to load data:', error);
      showToast('Failed to load photos', 'error');
    } finally {
      setLoading(false);
    }
  }, [isAdmin, showToast]);

  useEffect(() => {
    if (groupId && id) {
      loadData(Number(groupId), Number(id));
    }
  }, [groupId, id, loadData]);

  const handleDeleteImage = (imageId: number) => {
    if (!groupId || !id) return;
    // The dialog would open behind the lightbox, as in handleDeleteVideo.
    closeLightbox();
    openConfirmDialog(
      'Delete Photo',
      'Are you sure you want to delete this photo?',
      async () => {
        try {
          await animalsApi.deleteImage(Number(groupId), Number(id), imageId);
          showToast('Photo deleted successfully', 'success');
          await loadData(Number(groupId), Number(id));
        } catch (error) {
          console.error('Failed to delete image:', error);
          showToast('Failed to delete photo', 'error');
        }
      },
    );
  };

  const handleDeleteVideo = (videoId: number) => {
    if (!groupId || !id) return;
    // Close the lightbox before opening the confirm dialog: ConfirmDialog has
    // z-index 1000 and the lightbox has z-index 9999, so the dialog would render
    // invisibly behind the player if we didn't dismiss it first.
    setSelectedVideo(null);
    openConfirmDialog(
      'Delete Video',
      'Are you sure you want to delete this video?',
      async () => {
        try {
          await animalsApi.deleteVideo(Number(groupId), Number(id), videoId);
          showToast('Video deleted successfully', 'success');
          await loadData(Number(groupId), Number(id));
        } catch {
          showToast('Failed to delete video', 'error');
        }
      },
    );
  };

  const handleUpload = async () => {
    if (!uploadFile || !groupId || !id) return;

    setUploading(true);
    try {
      await animalsApi.uploadImageToGallery(Number(groupId), Number(id), uploadFile, uploadCaption);
      showToast('Photo uploaded successfully', 'success');
      setShowUploadModal(false);
      setUploadFile(null);
      setUploadCaption('');
      if (uploadPreviewUrl) {
        URL.revokeObjectURL(uploadPreviewUrl);
        setUploadPreviewUrl('');
        setPreviewWidth(null);
        setPreviewHeight(null);
      }
      loadData(Number(groupId), Number(id)); // Reload images
    } catch (error) {
      console.error('Upload failed:', error);
      showToast('Failed to upload photo', 'error');
    } finally {
      setUploading(false);
    }
  };

  const handleEditorSave = async (croppedBlob: Blob) => {
    setShowImageEditor(false);
    // Create a File object from the Blob with proper filename
    const fileName = `cropped-image-${Date.now()}.jpg`;
    const file = new File([croppedBlob], fileName, { type: 'image/jpeg' });
    setUploadFile(file);
    setShowUploadModal(true);
    const previewUrl = URL.createObjectURL(file);
    setUploadPreviewUrl(previewUrl);
    const img = new Image();
    img.onload = () => {
      setPreviewWidth(img.naturalWidth);
      setPreviewHeight(img.naturalHeight);
    };
    img.src = previewUrl;
    // Clean up preview URL
    if (editingImageUrl) {
      URL.revokeObjectURL(editingImageUrl);
      setEditingImageUrl('');
    }
  };

  const handleEditorCancel = () => {
    setShowImageEditor(false);
    setShowUploadModal(true);
    // Clean up preview URL
    if (editingImageUrl) {
      URL.revokeObjectURL(editingImageUrl);
      setEditingImageUrl('');
    }
  };

  const handleSetProfilePicture = async (imageId: number) => {
    // Prevent concurrent calls - all checks must pass atomically
    if (!id || !groupId || settingProfile !== null) return;
    
    // Store original state for rollback
    const originalImages = [...images];
    const originalSelectedPhoto = selectedPhoto;

    setSettingProfile(imageId);
    
    // Optimistic update - immediately update UI
    setImages(prev => prev.map(img => ({
      ...img,
      is_profile_picture: img.id === imageId
    })));
    
    if (selectedPhoto) {
      setSelectedPhoto(prev => prev ? { ...prev, is_profile_picture: prev.id === imageId } : null);
    }

    try {
      await animalsApi.setProfilePicture(Number(groupId), Number(id), imageId);
      showToast('✅ Profile picture updated!', 'success');
      
      // Reload to sync with server
      loadData(Number(groupId), Number(id));
    } catch (error) {
      console.error('Set profile picture failed:', error);
      // Rollback optimistic update on error
      setImages(originalImages);
      setSelectedPhoto(originalSelectedPhoto);
      showToast('Failed to set profile picture', 'error');
    } finally {
      setSettingProfile(null);
    }
  };

  const openLightbox = (index: number) => {
    setLightboxIndex(index);
    setSelectedPhoto(images[index]);
  };

  const closeLightbox = () => {
    setLightboxIndex(-1);
    setSelectedPhoto(null);
  };

  const nextPhoto = () => {
    const nextIndex = (lightboxIndex + 1) % images.length;
    setLightboxIndex(nextIndex);
    setSelectedPhoto(images[nextIndex]);
  };

  const prevPhoto = () => {
    const prevIndex = (lightboxIndex - 1 + images.length) % images.length;
    setLightboxIndex(prevIndex);
    setSelectedPhoto(images[prevIndex]);
  };

  const handleKeyDown = (e: KeyboardEvent) => {
    if (lightboxIndex === -1) return;
    if (e.key === 'Escape') closeLightbox();
    if (e.key === 'ArrowRight') nextPhoto();
    if (e.key === 'ArrowLeft') prevPhoto();
  };

  useEffect(() => {
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lightboxIndex, images]);

  // Cleanup upload preview URL on unmount to prevent memory leaks
  useEffect(() => {
    return () => {
      if (uploadPreviewUrl) {
        URL.revokeObjectURL(uploadPreviewUrl);
      }
    };
  }, [uploadPreviewUrl]);

  if (loading) {
    return <div className="loading">Loading photos...</div>;
  }

  if (!animal) {
    return <div className="error">Animal not found</div>;
  }

  return (
    <div className="photo-gallery-page">
      <div className="photo-gallery-container">
        <div className="gallery-header">
          <Link to={`/groups/${groupId}/animals/${id}/view`} className="back-link">
            ← Back to {animal.name}
          </Link>
          <h1>{animal.name}'s Photos</h1>
          <div className="gallery-header-actions">
            <p className="photo-count">
              {images.length} {images.length === 1 ? 'photo' : 'photos'}, {videos.length}{' '}
              {videos.length === 1 ? 'video' : 'videos'}
            </p>
            <input
              ref={mediaInputRef}
              type="file"
              accept="image/*,video/mp4,video/quicktime,.mov"
              style={{ display: 'none' }}
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (!file) return;
                e.target.value = '';
                if (file.type.startsWith('video/')) {
                  setPendingVideoFile(file);
                  setShowVideoUpload(true);
                } else if (!file.type.startsWith('image/')) {
                  showToast('Please select a photo or a video', 'error');
                } else {
                  setEditingImageUrl(URL.createObjectURL(file));
                  setShowImageEditor(true);
                }
              }}
            />
            <button className="btn-primary" onClick={() => mediaInputRef.current?.click()}>
              + Upload Media
            </button>
          </div>
        </div>

        {isAdmin && deletedImages.length > 0 && (
          <div className="admin-section">
            <button
              className="btn-toggle-deleted"
              onClick={() => setShowDeleted(!showDeleted)}
            >
              {showDeleted ? '🔽 Hide' : '▶️ Show'} Deleted Photos ({deletedImages.length})
            </button>
          </div>
        )}

        {showDeleted && deletedImages.length > 0 && (
          <div className="deleted-photos-section">
            <h3>Deleted Photos (Admin View)</h3>
            <div className="photos-grid">
              {deletedImages.filter(img => img.animal_id === Number(id)).map((image) => (
                <div key={image.id} className="photo-card deleted-photo">
                  <div className="deleted-badge">🗑️ DELETED</div>
                  <img src={image.image_url} alt={image.caption || 'Deleted photo'} />
                  <div className="photo-info">
                    <span className="photo-author">{image.user?.username}</span>
                    <span className="photo-date">
                      {new Date(image.created_at).toLocaleDateString()}
                    </span>
                  </div>
                  {image.caption && (
                    <div className="photo-caption">{image.caption}</div>
                  )}
                  <div className="photo-meta">
                    Deleted: {new Date(image.deleted_at!).toLocaleDateString()}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {images.length === 0 && videos.length === 0 ? (
          <div className="no-photos">
            <p>No media has been shared for {animal.name} yet.</p>
            <button className="btn-primary" onClick={() => mediaInputRef.current?.click()}>
              Upload First Media
            </button>
          </div>
        ) : (
          <div className="photos-grid">
            {images.map((image, index) => (
              <div
                key={`img-${image.id}`}
                className="photo-card"
                onClick={() => openLightbox(index)}
              >
                {image.is_profile_picture && (
                  <div className="profile-badge">Profile Picture</div>
                )}
                <img src={image.image_url} alt={image.caption || `Photo ${index + 1}`} />
                <div className="photo-info">
                  <span className="photo-author">{image.user?.username}</span>
                  <span className="photo-date">{new Date(image.created_at).toLocaleDateString()}</span>
                </div>
                {image.caption && <div className="photo-caption">{image.caption}</div>}
              </div>
            ))}
            {videos.map((video) => (
              <div
                key={`vid-${video.id}`}
                className="photo-card video-card"
                onClick={() => setSelectedVideo(video)}
              >
                <div className="video-thumbnail-wrapper">
                  <img src={video.thumbnail_url} alt={video.caption || 'Video thumbnail'} />
                  <div className="play-overlay">▶</div>
                </div>
                <div className="photo-info">
                  <span className="photo-author">{video.user?.username}</span>
                  <span className="photo-date">{new Date(video.created_at).toLocaleDateString()}</span>
                </div>
                {video.caption && <div className="photo-caption">{video.caption}</div>}
              </div>
            ))}
          </div>
        )}

        {/* Lightbox */}
        {selectedPhoto && lightboxIndex >= 0 && (
          <div className="lightbox" onClick={closeLightbox}>
            <div className="lightbox-content" onClick={(e) => e.stopPropagation()}>
              <button className="lightbox-close" onClick={closeLightbox}>
                ✕
              </button>
              <button
                className="lightbox-nav lightbox-prev"
                onClick={prevPhoto}
                disabled={images.length <= 1}
              >
                ‹
              </button>
              <div className="lightbox-image-container">
                <img src={selectedPhoto.image_url} alt={selectedPhoto.caption || 'Full size'} />
                <div className="lightbox-info">
                  {selectedPhoto.caption && (
                    <p className="lightbox-caption">{selectedPhoto.caption}</p>
                  )}
                  {selectedPhoto.is_profile_picture && (
                    <div className="profile-badge-large">Current Profile Picture</div>
                  )}
                  <div className="lightbox-meta">
                    <span>By {selectedPhoto.user?.username}</span>
                    <span>
                      {new Date(selectedPhoto.created_at).toLocaleDateString()} at{' '}
                      {new Date(selectedPhoto.created_at).toLocaleTimeString([], {
                        hour: '2-digit',
                        minute: '2-digit',
                      })}
                    </span>
                    <span>
                      {selectedPhoto.width} × {selectedPhoto.height} px
                    </span>
                  </div>
                  <div className="lightbox-actions">
                    {!selectedPhoto.is_profile_picture && (
                      <div className="profile-picture-action">
                        <button
                          className="btn-primary"
                          onClick={() => handleSetProfilePicture(selectedPhoto.id)}
                          disabled={settingProfile !== null}
                          aria-label="Set this image as the animal's main profile picture"
                        >
                          {settingProfile === selectedPhoto.id ? (
                            <>⏳ Setting...</>
                          ) : (
                            <>⭐ Set as Profile Picture</>
                          )}
                        </button>
                        <p className="action-help-text">
                          This will become the main photo shown on {animal.name}'s card
                        </p>
                      </div>
                    )}
                    {(isAdmin || selectedPhoto.user?.id === user?.id) && (
                      <button
                        className="btn-danger"
                        onClick={() => handleDeleteImage(selectedPhoto.id)}
                      >
                        Delete Photo
                      </button>
                    )}
                  </div>
                  <p className="lightbox-counter">
                    {lightboxIndex + 1} / {images.length}
                  </p>
                </div>
              </div>
              <button
                className="lightbox-nav lightbox-next"
                onClick={nextPhoto}
                disabled={images.length <= 1}
              >
                ›
              </button>
            </div>
          </div>
        )}

        {/* Video player modal */}
        {selectedVideo && (
          <div className="lightbox" onClick={() => setSelectedVideo(null)}>
            <div className="lightbox-content" onClick={(e) => e.stopPropagation()}>
              <button className="lightbox-close" onClick={() => setSelectedVideo(null)}>✕</button>
              <div className="lightbox-image-container">
                <video
                  src={selectedVideo.video_url}
                  controls
                  style={{ maxWidth: '100%', maxHeight: '80vh' }}
                />
                <div className="lightbox-info">
                  {selectedVideo.caption && (
                    <p className="lightbox-caption">{selectedVideo.caption}</p>
                  )}
                  <div className="lightbox-meta">
                    <span>By {selectedVideo.user?.username}</span>
                    <span>{new Date(selectedVideo.created_at).toLocaleDateString()}</span>
                  </div>
                  <div className="lightbox-actions">
                    {(isAdmin || selectedVideo.user?.id === user?.id) && (
                      <button
                        className="btn-danger"
                        onClick={() => handleDeleteVideo(selectedVideo.id)}
                      >
                        Delete Video
                      </button>
                    )}
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Video upload modal */}
        {groupId && id && (
          <Modal
            isOpen={showVideoUpload}
            onClose={() => { setShowVideoUpload(false); setPendingVideoFile(null); }}
            title="Upload Video"
            size="small"
          >
            <VideoUpload
              groupId={Number(groupId)}
              animalId={Number(id)}
              preselectedFile={pendingVideoFile ?? undefined}
              onSuccess={() => {
                setShowVideoUpload(false);
                setPendingVideoFile(null);
                showToast('Video uploaded successfully', 'success');
                loadData(Number(groupId), Number(id));
              }}
              onCancel={() => { setShowVideoUpload(false); setPendingVideoFile(null); }}
            />
          </Modal>
        )}

        {/* Upload Modal */}
        {showUploadModal && (
          <div className="modal-overlay" onClick={() => setShowUploadModal(false)}>
            <div className="modal-content" onClick={(e) => e.stopPropagation()}>
              <div className="modal-header">
                <h2>Upload Photo</h2>
              </div>
              <div className="modal-body">
                <div className="form-field">
                  <label>Photo</label>
                  {uploadFile && uploadPreviewUrl ? (
                    <div className="image-preview" aria-live="polite">
                      <div className="image-preview-thumb">
                        <img src={uploadPreviewUrl} alt={uploadFile.name} />
                        <span className="image-preview-badge">Edited</span>
                      </div>
                      <div className="image-preview-meta">
                        <p className="image-name">{uploadFile.name}</p>
                        <p className="image-details">
                          {(uploadFile.size / 1024).toFixed(1)} KB
                          {previewWidth && previewHeight && (
                            <> · {previewWidth}×{previewHeight}px</>
                          )}
                        </p>
                        <div className="image-preview-actions">
                          <button
                            type="button"
                            className="btn-secondary small"
                            onClick={() => {
                              setUploadFile(null);
                              if (uploadPreviewUrl) {
                                URL.revokeObjectURL(uploadPreviewUrl);
                                setUploadPreviewUrl('');
                              }
                              setPreviewWidth(null);
                              setPreviewHeight(null);
                            }}
                          >
                            Replace Image
                          </button>
                          <button
                            type="button"
                            className="btn-secondary small"
                            onClick={() => {
                              if (uploadPreviewUrl) {
                                setEditingImageUrl(uploadPreviewUrl);
                                setShowImageEditor(true);
                                setShowUploadModal(false);
                              }
                            }}
                          >
                            Re-Edit
                          </button>
                        </div>
                      </div>
                    </div>
                  ) : (
                    <input
                      type="file"
                      accept="image/*"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (file) {
                          if (!file.type.startsWith('image/')) {
                            showToast('Please select an image file', 'error');
                            return;
                          }
                          const previewUrl = URL.createObjectURL(file);
                          setEditingImageUrl(previewUrl);
                          setShowImageEditor(true);
                          setShowUploadModal(false);
                        }
                      }}
                    />
                  )}
                </div>
                <div className="form-field">
                  <label>Caption (optional)</label>
                  <textarea
                    value={uploadCaption}
                    onChange={(e) => setUploadCaption(e.target.value)}
                    placeholder="Add a caption for this photo..."
                    rows={3}
                  />
                </div>
              </div>
              <div className="modal-actions">
                <button
                  className="btn-secondary"
                  onClick={() => {
                    setShowUploadModal(false);
                    setUploadFile(null);
                    setUploadCaption('');
                    if (uploadPreviewUrl) {
                      URL.revokeObjectURL(uploadPreviewUrl);
                      setUploadPreviewUrl('');
                      setPreviewWidth(null);
                      setPreviewHeight(null);
                    }
                  }}
                  disabled={uploading}
                >
                  Cancel
                </button>
                <button
                  className="btn-primary"
                  onClick={handleUpload}
                  disabled={!uploadFile || uploading}
                >
                  {uploading ? 'Uploading...' : 'Upload'}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Image Editor Modal */}
        {showImageEditor && editingImageUrl && (
          <ImageEditor
            imageSrc={editingImageUrl}
            onSave={handleEditorSave}
            onCancel={handleEditorCancel}
            aspectRatio={4 / 3}
          />
        )}
      </div>
      <ConfirmDialog
        isOpen={confirmDialog.isOpen}
        title={confirmDialog.title}
        message={confirmDialog.message}
        variant="danger"
        confirmLabel="Delete"
        onConfirm={confirmDialog.onConfirm}
        onCancel={closeConfirmDialog}
      />
    </div>
  );
};

const PhotoGallery: React.FC = () => {
  const { groupId, id } = useParams();
  const { user } = useAuth();
  if (!useNewLook()) return <TodaysPhotoGallery />;
  // Starts over for another animal or account, as the animal's page does.
  return <AnimalPage key={`${user?.public_id} ${groupId} ${id}`} groupId={Number(groupId)} animalId={Number(id)} photos />;
};

export default PhotoGallery;
