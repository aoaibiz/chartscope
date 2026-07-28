/**
 * One error shape for everything the API can refuse, carrying the HTTP status
 * and a message that is already safe to show a person. Provider bodies are
 * mapped into these; they are never forwarded verbatim.
 */
export class UpstreamError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, message: string, code = "upstream_error") {
    super(message);
    this.name = "UpstreamError";
    this.status = status;
    this.code = code;
  }
}
