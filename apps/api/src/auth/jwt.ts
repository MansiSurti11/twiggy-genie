import jwt from "jsonwebtoken";

const DEV_SECRET = "twiggy-genie-dev-secret-change-in-production";

export function getJwtSecret(): string {
  const configured = process.env.JWT_SECRET?.trim();
  if (configured) return configured;
  if (process.env.NODE_ENV === "production") {
    throw new Error("JWT_SECRET environment variable must be set in production");
  }
  return DEV_SECRET;
}

export interface JwtPayload {
  sub: string;
  email: string;
}

export function signJwt(payload: JwtPayload, expiresIn: string | number = "7d"): string {
  return jwt.sign(payload, getJwtSecret(), {
    expiresIn: expiresIn as jwt.SignOptions["expiresIn"],
  });
}

export function verifyJwt(token: string): JwtPayload {
  const decoded = jwt.verify(token, getJwtSecret());
  if (typeof decoded === "string" || !decoded.sub) {
    throw new Error("Invalid token payload");
  }
  return {
    sub: String(decoded.sub),
    email: typeof decoded.email === "string" ? decoded.email : "",
  };
}
