import { HttpStatus, Logger, type ArgumentsHost } from '@nestjs/common';
import { ApiException } from './api-error';
import { ApiExceptionFilter } from './api-exception.filter';

function host() {
  const response = { setHeader: jest.fn(), status: jest.fn().mockReturnThis(), json: jest.fn() };
  const request = { method: 'GET', url: '/api/v1/x', requestId: 'req-1' };
  const arguments_ = { switchToHttp: () => ({ getRequest: () => request, getResponse: () => response }) } as unknown as ArgumentsHost;
  return { arguments_, response };
}

describe('ApiExceptionFilter logging', () => {
  let warn: jest.SpyInstance;
  let error: jest.SpyInstance;

  beforeEach(() => {
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  it('logs a deliberate 503 (maintenance) as one quiet line, not an error with a stack', () => {
    const { arguments_, response } = host();
    new ApiExceptionFilter().catch(new ApiException(HttpStatus.SERVICE_UNAVAILABLE, 'MAINTENANCE', 'Back soon.', null, { 'Retry-After': '60' }), arguments_);
    expect(error).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toContain('MAINTENANCE');
    expect(response.setHeader).toHaveBeenCalledWith('Retry-After', '60');
    expect(response.status).toHaveBeenCalledWith(503);
  });

  it('still logs an unexpected failure as an error with its stack', () => {
    const { arguments_, response } = host();
    new ApiExceptionFilter().catch(new Error('database is down'), arguments_);
    expect(error).toHaveBeenCalledTimes(1);
    expect(response.status).toHaveBeenCalledWith(500);
  });

  it('does not log client errors at all', () => {
    const { arguments_ } = host();
    new ApiExceptionFilter().catch(new ApiException(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'Nope.'), arguments_);
    expect(error).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  });
});
