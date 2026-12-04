import type { Env } from './types';

export interface AuthenticatedProject {
  id: string;
  issuer: string;
  apiKeyId: string;
}

export type AppEnv = {
  Bindings: Env;
  Variables: {
    requestId: string;
    project: AuthenticatedProject;
    adminEmail: string | null;
  };
};
