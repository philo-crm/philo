/**
 * Caps the attachment routes must enforce. Nothing in the server implements
 * them yet — the tests that import this file are the spec, and they fail
 * until a lead, the whole instance, and in-flight upload bodies are all bounded.
 *
 * The per-file cap stays 10 MB (`MAX_ATTACHMENT_BYTES`). A lead may hold two
 * such files. The instance may hold three, on any leads, whoever uploads them.
 * Two attachment bodies may be buffered at once; a third is refused before it
 * is read. The same buffer limit applies to authenticated MCP posts, because
 * that body is buffered before the server can tell an attachment from any
 * other tool call, and standalone runs both in one process.
 */
export const MAX_LEAD_ATTACHMENT_BYTES = 20 * 1024 * 1024
export const MAX_INSTANCE_ATTACHMENT_BYTES = 30 * 1024 * 1024
export const MAX_CONCURRENT_ATTACHMENT_UPLOADS = 2

/** Quota exhausted: the file itself is under the per-file cap, the total is not. */
export const ATTACHMENT_QUOTA_ERROR = 'attachment_quota_exceeded'

/** Another upload is already buffering, so this body was not read. */
export const ATTACHMENT_BUSY_ERROR = 'attachment_upload_busy'
