import express from 'express';
import { authStub } from './middleware/auth';
import { requireViewer } from './middleware/requireViewer';
import { findResources, listResourcesPage } from './data/resources';
import { ROLES } from './data/users';
import { listResourcesQuerySchema } from './http/resourceQuery';
import { decodeCursor, encodeCursor, type Cursor } from './http/cursor';

export function createApp() {
  const app = express();
  app.use(express.json());
  app.use(authStub);
  app.use(requireViewer);

  app.get('/resources', async (req, res, next) => {
    try {
      const parsed = listResourcesQuerySchema.safeParse(req.query);
      if (!parsed.success) {
        return res.status(400).json({
          error: {
            message: 'Invalid query parameters',
            details: parsed.error.issues.map((i) => ({
              field: i.path.join('.'),
              message: i.message,
            })),
          },
        });
      }

      const { type, status, limit, cursor: cursorToken } = parsed.data;

      let cursor: Cursor | null = null;
      if (cursorToken !== undefined) {
        cursor = decodeCursor(cursorToken);
        if (cursor === null) {
          return res.status(400).json({ error: { message: 'Invalid cursor' } });
        }
      }

      const { rows, nextCursor } = await listResourcesPage({
        viewer: req.viewer!,
        type,
        status,
        cursor,
        limit,
      });

      res.json({
        data: rows,
        nextCursor: nextCursor ? encodeCursor(nextCursor) : null,
      });
    } catch (err) {
      next(err);
    }
  });

  app.get('/resources/recent', async (req, res, next) => {
    try {
      const resources = await findResources({ viewer: req.viewer!, limit: 10 });
      res.json(resources);
    } catch (err) {
      next(err);
    }
  });

  app.get('/users/:userId/resources', async (req, res, next) => {
    try {
      const ownerId = Number(req.params.userId);
      if (!Number.isInteger(ownerId)) {
        return res.status(400).json({ error: { message: 'Invalid userId' } });
      }

      const viewer = req.viewer!;
      if (viewer.role !== ROLES.ADMIN && viewer.id !== ownerId) {
        return res.status(403).json({ error: { message: 'Forbidden' } });
      }

      const resources = await findResources({ viewer, ownerId });
      res.json(resources);
    } catch (err) {
      next(err);
    }
  });

  app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    console.error(err);
    res.status(500).json({ error: { message: 'Internal Server Error' } });
  });

  return app;
}
