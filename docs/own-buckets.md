# Buckets of one's own

Some teams must keep their content in their own storage. Administrators can register more S3-compatible buckets (Cloudflare R2, AWS S3, RustFS, Ceph, Garage and others) and assign one to a team.

- **Register a bucket** in **Administration → Storage → Buckets of one's own**: a name, the endpoint (empty for AWS S3), the region, the bucket name, path-style URLs when the store needs them, and an access key. Artifact Center writes, reads and deletes a test object before it saves the bucket. The secret is stored encrypted (AES-256-GCM, with a key derived from `AUTH_SECRET`) and is never shown again.
- **Assign it** in **Administration → Teams**. The team's new content is stored in its bucket. Content stored before stays where it is and keeps working.
- **Give the key** read and write access to that bucket only. Uploads go straight from the publisher's machine to the bucket by presigned URL, and large files are served from it the same way, so the bucket must allow the same CORS and presigned requests as the instance's own storage (see the deployment guides).
- Content is never deduplicated across buckets: the same file in a team's bucket and in the instance's storage is stored twice.
- A bucket can be removed once no team uses it, it holds nothing (bytes of deleted content are reclaimed a day after nothing refers to them), and no upload or deletion is in progress in it.
- **Keep `AUTH_SECRET`.** Bucket secrets are encrypted with a key derived from it: if it changes, Artifact Center can no longer read the buckets, and the content stored in them stops opening until the old value is back (or the buckets are registered again with their keys).
