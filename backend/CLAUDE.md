<stack>
  Bun runtime, Hono web framework, Zod validation.
</stack>

<structure>
  src/index.ts     — App entry, middleware, route mounting
  src/routes/      — Route modules (create as needed)
</structure>

<routes>
  Create routes in src/routes/ and mount them in src/index.ts.

  Example route file (src/routes/todos.ts):
  ```typescript
  import { Hono } from "hono";
  import { zValidator } from "@hono/zod-validator";
  import { z } from "zod";

  const todosRouter = new Hono();

  todosRouter.get("/", (c) => {
    return c.json({ todos: [] });
  });

  todosRouter.post(
    "/",
    zValidator("json", z.object({ title: z.string() })),
    (c) => {
      const { title } = c.req.valid("json");
      return c.json({ todo: { id: "1", title } });
    }
  );

  export { todosRouter };
  ```

  Mount in src/index.ts:
  ```typescript
  import { todosRouter } from "./routes/todos";
  app.route("/api/todos", todosRouter);
  ```

  IMPORTANT: Make sure all endpoints and routes are prefixed with `/api/`
</routes>

<gotchas>
  - Never write text shaped like an import (the word "from" followed by a quoted phrase) in a
    comment or string under src/. Vibecode's start-up script scans for it, takes the phrase for an
    npm package, and either installs it or stops this sandbox's backend from starting.
  - The live server is the owner's Windows desktop, reached over Tailscale. It must never fetch its
    own public URL: read stored files with loadImage() in src/lib/file-storage.ts.
  - One bad record must never fail a whole sync batch. Tablets resend the same batch forever, so
    everything behind it gets stuck. Check items one by one inside the loop, not in the Zod schema.
  - Never delete Pledge or Photo rows when erasing guest data. Blank the address and delete the files:
    the rows are what the Pledges tab counts (src/lib/pledge-tracker.ts).
  - Prisma relation filters between Photo and Pledge (`pledges: { some: ... }`) take over 20 seconds at
    the owner's real volume (about 1,000 pledges a week). Use one grouped SQL query instead.
</gotchas>

<database>
  No database is configured by default.
  If the user needs to persist data or have user accounts, use the database-auth skill and then update this file to reflect the changes.
</database>

<package_management>
  CRITICAL: After using `bun add` to install any package, you MUST immediately commit the updated package.json:

  ```bash
  bun add some-package
  git add package.json bun.lock
  git commit -m "chore: add some-package dependency"
  ```

  Why: If package.json is not committed, the package will be lost when the sandbox restarts,
  causing "Cannot find package" errors on the next session.
</package_management>