import { HttpException, type HttpStatus } from '@nestjs/common';

/** Every error from the ingest API has a stable `error` code agents can act on. */
export interface IngestErrorBody {
  error:
    | 'missing_token'
    | 'invalid_token'
    | 'rate_limited'
    | 'unsupported_version'
    | 'invalid_reading'
    | 'collected_in_future';
  message: string;
  [detail: string]: unknown;
}

export class IngestError extends HttpException {
  constructor(status: HttpStatus, body: IngestErrorBody) {
    super(body, status);
  }
}
