import { withAuth } from "next-auth/middleware";

// The bare default export doesn't see authOptions.pages, so signed-out
// visitors detoured through /api/auth/signin before landing on /login.
export default withAuth({ pages: { signIn: "/login" } });

export const config = {
  matcher: ["/statistics", "/words", "/practice", "/chat", "/settings"],
};
