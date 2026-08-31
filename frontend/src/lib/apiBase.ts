// API base URL utilities
//
// In the Docker build, `.env` is excluded from the build context (see
// frontend/.dockerignore), so Vite only ever sees VITE_BACKEND_URL if it is
// passed as a build ARG (see frontend/Dockerfile and docker-compose.yml).
// This fallback chain mirrors the one already used in secureApi.ts so a
// missing build arg degrades to a usable absolute URL instead of an empty
// string, which would otherwise turn every request into a same-origin
// request against the nginx-served SPA.

export const getApiBase = (): string => {
  return (
    import.meta.env.VITE_BACKEND_URL ||
    import.meta.env.VITE_API_URL ||
    'http://localhost:8000'
  );
};

export const getApiUrl = (path: string): string => {
  const base = getApiBase();
  return `${base}${path}`;
};