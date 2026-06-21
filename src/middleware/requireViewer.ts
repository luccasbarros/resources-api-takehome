import { NextFunction, Request, Response } from 'express';
import { getUserById, type Viewer } from '../data/users';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      viewer?: Viewer;
    }
  }
}

export async function requireViewer(req: Request, res: Response, next: NextFunction) {
  if (req.userId === undefined || Number.isNaN(req.userId)) {
    return res.status(401).json({ error: { message: 'Unauthorized' } });
  }

  try {
    const viewer = await getUserById(req.userId);
    if (viewer === null) {
      return res.status(401).json({ error: { message: 'Unauthorized' } });
    }
    req.viewer = viewer;
    next();
  } catch (err) {
    next(err);
  }
}
