export interface AuthenticatedMember {
  id: string;
  externalSubject: string;
  displayName: string;
  email: string;
  active: boolean;
  roles: string[];
  primaryRole: string;
}

declare global {
  namespace Express {
    interface Request {
      member?: AuthenticatedMember;
    }
  }
}
