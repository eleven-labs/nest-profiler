import type { Server } from 'node:http';
import { Controller, Get, Post } from '@nestjs/common';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { ProfilerModule } from '../nest-profiler.module.js';
import { TracerService } from '../services/tracer.service.js';
import { ProfilerStorageService } from '../services/profiler-storage.service.js';
import type { HttpRequestData } from '../interfaces/profile.interface.js';

/**
 * Express 5 matches middleware routes with path-to-regexp 8, where `*path` needs at least one
 * character after the slash: a middleware registered on it never ran for `/`, so the root route
 * of an application was not profiled. Regression coverage for #436.
 */
@Controller()
class RootController {
  @Get()
  home(): string {
    return 'home';
  }

  @Post()
  create(): string {
    return 'created';
  }

  @Get('hello')
  hello(): string {
    return 'world';
  }
}

describe('ProfilerModule on the root route', () => {
  let app: INestApplication;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [ProfilerModule.forRoot({})],
      controllers: [RootController],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  const server = (): Server => app.getHttpServer() as Server;

  it.each([
    ['GET', '/'],
    ['POST', '/'],
    ['GET', '/hello'],
  ])('profiles %s %s', async (method, path) => {
    const res = await (method === 'GET'
      ? request(server()).get(path)
      : request(server()).post(path));
    expect(res.status).toBeLessThan(300);
    const token = res.headers['x-debug-token'];
    expect(typeof token).toBe('string');

    await app.get(TracerService).flush();
    const profile = await app.get(ProfilerStorageService).findOne(token as string);
    expect((profile?.entrypoint.data as HttpRequestData | undefined)?.url).toBe(path);
  });

  it('still leaves the profiler UI unprofiled', async () => {
    const res = await request(server()).get('/_profiler');
    expect(res.headers['x-debug-token']).toBeUndefined();
  });
});
