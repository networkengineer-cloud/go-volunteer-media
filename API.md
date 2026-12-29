# API Documentation

All endpoints are prefixed with `/api` and require a valid JWT in the `Authorization: Bearer <token>` header unless noted.

---

## Animal Media

### Get Animal Media

```
GET /api/groups/:id/animals/:animalId/media
```

Returns all images and videos for an animal. Requires group membership.

**Response `200 OK`**
```json
{
  "images": [{ "id": 1, "image_url": "...", "caption": "", "user": { "id": 1, "username": "..." }, ... }],
  "videos": [{ "id": 1, "video_url": "...", "thumbnail_url": "...", "mime_type": "video/mp4", "user": { "id": 1, "username": "..." }, ... }]
}
```

**Errors:** `403` not a group member · `404` animal not found

---

### Upload Animal Video

```
POST /api/groups/:id/animals/:animalId/videos
Content-Type: multipart/form-data
```

Uploads a video and its thumbnail to Azure Blob Storage. Requires group membership and Azure storage configuration.

**Form fields**

| Field | Type | Required | Notes |
|-------|------|----------|-------|
| `video` | file | yes | MP4 or MOV, max 200 MB |
| `thumbnail` | file | yes | JPEG/PNG image, client-generated |
| `caption` | string | no | Max 500 characters |
| `duration_seconds` | integer | no | 0–3600 |

**Response `201 Created`** — the created `AnimalVideo` object with `user` preloaded.

**Errors:** `400` missing/invalid field · `403` access denied · `404` animal not found · `413` video too large · `415` unsupported format · `503` Azure not configured

---

### Delete Animal Video

```
DELETE /api/groups/:id/animals/:animalId/videos/:videoId
```

Permanently deletes a video and its Azure blobs. Only the uploader or a site admin may delete.

**Response `200 OK`**
```json
{ "message": "Video deleted successfully" }
```

**Errors:** `403` not owner or admin · `404` video or animal not found

---

## Animal Notes

### List an animal's notes

```
GET /api/groups/:id/animals/:animalId/comments
```

Requires group membership.

| Query | Notes |
|-------|-------|
| `limit`, `offset` | A page of at most 100, 10 unless given |
| `order` | `desc` (newest first, the default) or `asc` |
| `tags` | Comma-separated tag names; notes with any of them |
| `q` | Words to search for; notes with all of them in their text, in any case, also as part of a word |

**Response** `200 OK` with `comments`, `total` (all that match), `limit`, `offset` and `hasMore`.

### Create or edit a note

```
POST /api/groups/:id/animals/:animalId/comments
PUT  /api/groups/:id/animals/:animalId/comments/:commentId
```

Requires group membership; only the author may edit a note.

**Request**
```json
{
  "content": "Calm on the walk",
  "image_urls": ["/api/images/<uuid>", "/api/images/<uuid>"],
  "tag_ids": [1],
  "metadata": { "session_rating": 4 }
}
```

| Field | Notes |
|-------|-------|
| `content` | Required unless the note has at least one image |
| `image_urls` | The complete list of images in order, at most 10; `[]` removes them all. Each must be an uploaded image, or on edit one the note already has. Repeats are dropped |
| `image_url` | The first image, for clients that only know one. Ignored when `image_urls` is sent (`null` counts as not sent) |

When an edit sends no `image_urls`, `image_url` changes only the first image: the current value keeps every image, another replaces the first, and `""` removes the first so that the next one takes its place.

**Response** `201 Created` or `200 OK` with the note. `image_url` is always the first image (or `""`). `image_urls` lists them all, and is present only when there is more than one. The activity feed and the edit history (`.../comments/:commentId/history`) return the same two fields.

Deleting one of the animal's images also takes it out of the animal's notes. A note that had nothing else is deleted with it.

Image uploads (`POST /api/groups/:id/animals/:animalId/images` and `POST /api/animals/upload-image`) take an optional `upload_key` of up to 100 characters, a name of the client's own for the upload. Sending it again with the same key returns the image from the first time instead of adding it twice; for another animal it is a `409`.

**Errors:** `400` no text and no image, too many images, an empty or external address · `403` access denied · `404` animal or note not found
