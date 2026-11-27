import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  Outlet,
  Link,
  createRootRouteWithContext,
  useRouter,
  HeadContent,
  Scripts,
  type ErrorComponentProps,
} from "@tanstack/react-router";
import { useEffect, type ReactNode } from "react";

import appCss from "../styles.css?url";
import premiumCss from "../premium-ui.css?url";
import lumaCss from "../luma-ui.css?url";
import obsidianAtelierCss from "../obsidian-atelier.css?url";
import midnightAuroraCss from "../midnight-aurora.css?url";
import mcDesignSystemCss from "../mc-design-system.css?url";
import printCss from "../print.css?url";

// Web fonts load without blocking the first paint: a parser-inserted third-party stylesheet
// holds rendering until Google answers, while a script-inserted one never does (the CSS
// already asks for font-display: swap, so text shows in the fallback font meanwhile).
const FONT_STYLESHEET =
  "https://fonts.googleapis.com/css2?family=DM+Sans:wght@400;500;600;700&family=Plus+Jakarta+Sans:wght@500;600;700;800&family=JetBrains+Mono:wght@400;500;600&display=swap";
const FONT_LOADER = `(function(){try{if(document.querySelector('link[data-mc-fonts]'))return;var l=document.createElement('link');l.rel='stylesheet';l.href=${JSON.stringify(FONT_STYLESHEET)};l.setAttribute('data-mc-fonts','');document.head.appendChild(l);}catch(e){}})();`;

function NotFoundComponent() {
  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4">
      <div className="max-w-md text-center">
        <h1 className="text-7xl font-bold text-foreground">404</h1>
        <h2 className="mt-4 text-xl font-semibold text-foreground">Page not found</h2>
        <p className="mt-2 text-sm text-muted-foreground">
          The page you're looking for doesn't exist or has been moved.
        </p>
        <div className="mt-6">
          <Link
            to="/"
            className="inline-flex items-center justify-center rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90"
          >
            Go home
          </Link>
        </div>
      </div>
    </div>
  );
}

function ErrorComponent({ error, reset }: ErrorComponentProps) {
  console.error(error);
  const router = useRouter();

  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4">
      <div className="max-w-md text-center">
        <h1 className="text-xl font-semibold tracking-tight text-foreground">
          This page didn't load
        </h1>
        <p className="mt-2 text-sm text-muted-foreground">
          Something went wrong on our end. You can try refreshing or head back home.
        </p>
        <div className="mt-6 flex flex-wrap justify-center gap-2">
          <button
            onClick={() => {
              router.invalidate();
              reset();
            }}
            className="inline-flex items-center justify-center rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90"
          >
            Try again
          </button>
          <a
            href="/"
            className="inline-flex items-center justify-center rounded-md border border-input bg-background px-4 py-2 text-sm font-medium text-foreground transition-colors hover:bg-accent"
          >
            Go home
          </a>
        </div>
      </div>
    </div>
  );
}

export const Route = createRootRouteWithContext<{ queryClient: QueryClient }>()({
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1, viewport-fit=cover" },
      { name: "theme-color", content: "#f7f6f1" },
      { name: "apple-mobile-web-app-capable", content: "yes" },
      { name: "apple-mobile-web-app-status-bar-style", content: "black-translucent" },
      { title: "Mission Control — Productivity OS" },
      { name: "description", content: "A productivity-first operating system for websites, revenue assets, tasks and growth." },
      { name: "author", content: "Mission Control" },
      { property: "og:title", content: "Mission Control — Productivity OS" },
      { property: "og:description", content: "Operate websites, growth assets, tasks and revenue from one focused cockpit." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
      { name: "twitter:title", content: "Mission Control — Productivity OS" },
      { name: "twitter:description", content: "Operate websites, growth assets, tasks and revenue from one focused cockpit." },
    ],
    links: [
      {
        rel: "stylesheet",
        href: appCss,
      },
      {
        rel: "stylesheet",
        href: premiumCss,
      },
      {
        rel: "stylesheet",
        href: lumaCss,
      },
      {
        rel: "stylesheet",
        href: obsidianAtelierCss,
      },
      {
        rel: "stylesheet",
        href: midnightAuroraCss,
      },
      // Today's stylesheets (today-wow, today-lux) load with the Today page and DayClose.
      // print.css applies only when printing, so it does not block first paint.
      { rel: "stylesheet", href: printCss, media: "print" },
      {
        rel: "stylesheet",
        href: mcDesignSystemCss,
      },
      { rel: "preconnect", href: "https://fonts.googleapis.com" },
      { rel: "preconnect", href: "https://fonts.gstatic.com", crossOrigin: "anonymous" },
      { rel: "icon", href: "/favicon.svg", type: "image/svg+xml" },
      { rel: "alternate icon", href: "/favicon.ico", type: "image/x-icon" },
    ],
    scripts: [{ children: FONT_LOADER }],
  }),

  shellComponent: RootShell,
  component: RootComponent,
  notFoundComponent: NotFoundComponent,
  errorComponent: ErrorComponent,
});

function RootShell({ children }: { children: ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <HeadContent />
      </head>
      <body>
        {/* Fatal error overlay — hidden by default, shown by the global error handler in App.tsx */}
        <div
          id="mc-fatal"
          style={{
            display: "none",
            position: "fixed",
            inset: 0,
            zIndex: 99999,
            background: "#0d0f14",
            alignItems: "center",
            justifyContent: "center",
            padding: 24,
          }}
        />
        {/* Ambient depth layers — sit behind all content, above nothing.
            Purely decorative; removed by print + a11y-contrast modes. */}
        <div className="prism-aurora" aria-hidden="true" />
        <div className="prism-grain" aria-hidden="true" />
        {children}
        <Scripts />
      </body>
    </html>
  );
}

function RootComponent() {
  const { queryClient } = Route.useRouteContext();

  return (
    <QueryClientProvider client={queryClient}>
      {/* Required: nested routes render here. Removing <Outlet /> breaks all child routes. */}
      <Outlet />
    </QueryClientProvider>
  );
}
