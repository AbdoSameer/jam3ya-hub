export interface GeneratedRefreshToken {
  token: string;
  tokenHash: string;
}

export interface RefreshTokenGenerator {
  generate(): GeneratedRefreshToken;
  hash(token: string): string;
}
