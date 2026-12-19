import { ExecutionContext, HttpException, HttpStatus } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { RequestThrottleGuard } from './request-throttle.guard';

describe('RequestThrottleGuard request identity', () => {
  const handler = function importCSV() {};
  const otherHandler = function previewCSV() {};

  function context(ip: string, userId?: number, route = handler) {
    const response = { setHeader: jest.fn() };
    const request = { ip, ...(userId !== undefined ? { user: { userId } } : {}) };
    return {
      executionContext: {
        getHandler: () => route,
        switchToHttp: () => ({ getRequest: () => request, getResponse: () => response }),
      } as unknown as ExecutionContext,
      response,
    };
  }

  function expectBlocked(guard: RequestThrottleGuard, blocked: ReturnType<typeof context>) {
    try {
      guard.canActivate(blocked.executionContext);
      throw new Error('Expected request to be throttled');
    } catch (error) {
      expect(error).toBeInstanceOf(HttpException);
      expect((error as HttpException).getStatus()).toBe(HttpStatus.TOO_MANY_REQUESTS);
    }
    expect(blocked.response.setHeader).toHaveBeenCalledWith('Retry-After', expect.any(String));
  }

  let guard: RequestThrottleGuard;
  beforeEach(() => {
    guard = new RequestThrottleGuard({
      get: () => ({ limit: 1, windowMs: 60_000 }),
    } as unknown as Reflector);
  });

  it('does not share import limits between authenticated users at the same IP', () => {
    expect(guard.canActivate(context('192.0.2.1', 1).executionContext)).toBe(true);
    expect(guard.canActivate(context('192.0.2.1', 2).executionContext)).toBe(true);
    expectBlocked(guard, context('192.0.2.1', 1));
  });

  it('does not let one authenticated user bypass its limit by changing IP', () => {
    expect(guard.canActivate(context('192.0.2.1', 1).executionContext)).toBe(true);
    expectBlocked(guard, context('192.0.2.2', 1));
    expect(guard.canActivate(context('192.0.2.2', 1, otherHandler).executionContext)).toBe(true);
  });

  it('keeps public requests scoped by IP in a separate namespace', () => {
    expect(guard.canActivate(context('192.0.2.1').executionContext)).toBe(true);
    expectBlocked(guard, context('192.0.2.1'));
    expect(guard.canActivate(context('192.0.2.2').executionContext)).toBe(true);
    expect(guard.canActivate(context('192.0.2.1', 1).executionContext)).toBe(true);
  });
});
