// src/server/http/router.ts

export type RouteParams = Record<string, string>;
export type RouteHandler<T = unknown> = (params: RouteParams) => T;

type Method = 'GET' | 'POST' | 'DELETE' | 'PUT' | 'PATCH';

type Route<T> = {
  method: Method;
  pattern: RegExp;
  paramNames: string[];
  handler: RouteHandler<T>;
};

export type Router<T = unknown> = {
  get(path: string, handler: RouteHandler<T>): void;
  post(path: string, handler: RouteHandler<T>): void;
  match(method: string, path: string): { handler: RouteHandler<T>; params: RouteParams } | null;
};

export function createRouter<T = unknown>(): Router<T> {
  const routes: Array<Route<T>> = [];

  function add(method: Method, path: string, handler: RouteHandler<T>): void {
    const paramNames: string[] = [];
    const pattern = new RegExp(
      '^' + path.replace(/\/:([a-zA-Z_][a-zA-Z0-9_]*)/g, (_, name) => {
        paramNames.push(name);
        return '/([^/]+)';
      }) + '$'
    );
    routes.push({ method, pattern, paramNames, handler });
  }

  return {
    get: (path, handler) => add('GET', path, handler),
    post: (path, handler) => add('POST', path, handler),
    match(method: string, path: string) {
      for (const route of routes) {
        if (route.method !== method) continue;
        const match = route.pattern.exec(path);
        if (!match) continue;
        const params: RouteParams = {};
        route.paramNames.forEach((name, idx) => {
          params[name] = match[idx + 1] ?? '';
        });
        return { handler: route.handler, params };
      }
      return null;
    },
  };
}
