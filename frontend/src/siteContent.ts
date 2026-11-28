/**
 * Fallback copy, shown until `GET /api/site-content` answers or when it is unreachable. The live
 * project name, tagline, description and roles are edited by an admin in the portal; the
 * home-page brief below is edited here and published by a build.
 */
/** Home-page brief. Hard-coded on purpose: the four sections below are written into the layout, not edited in admin. */
export const projectBrief = {
  problem: 'In web services, a route can quietly lose the authorization check its sibling routes have. A new admin endpoint ships without the role check, and the code still compiles, passes its tests and looks fine in review. These gaps are easy to miss, and they are usually found only after something goes wrong. Reviewers have to compare routes by hand, and automated tools mostly look for known bad patterns, not for a route that differs from its own peers.',
  objectives: [
    'Extract the routes of a Rust web service (Actix-Web, Axum, Rocket or Poem) and the authorization evidence attached to each one.',
    'Group similar routes into peer groups and infer the authorization pattern they share.',
    'Report routes that depart from their peers, with the file, line and peer routes that support each finding.',
    'Be honest about uncertainty: separate verified checks from unverified ones, and never present "nothing found" as proof that a service is secure.',
    'Keep the decision with the developer by giving evidence to review instead of automated verdicts.',
  ],
  intendedUsers: 'Backend developers building Rust services who want a second pair of eyes on route-level authorization. Code reviewers and security-minded teammates who need to see where a service\u2019s routes differ in how they are protected. Students and researchers studying authorization drift and static analysis.',
  coreFeatures: [
    'Upload a Rust repository and get a route inventory with a plain-language status for each route: protected, identity required, unverified, or no authorization found.',
    'Peer-group reasoning that shows which routes were compared and the authorization pattern inferred for each group.',
    'Potential drift findings that point to the exact route, its peers and the evidence behind the flag.',
    'An interactive authorization graph showing how scopes, routes, handlers and checks connect.',
    'A downloadable PDF analysis report, with the raw JSON available, for the project record.',
  ],
}

export const siteContent = {
  projectName: 'ARCHER',
  tagline: 'Find the routes that lost their authorization check.',
  description: 'Archer is a static analysis tool for Rust web services (Actix-Web, Axum, Rocket and Poem) that finds authorization drift: routes that lack a check their sibling routes have. It extracts each route and the authorization evidence around it, compares routes against their peers, and reports differences with the file, line and supporting evidence behind each one. This portal is where the project lives. Run an analysis on your own repository, review the evidence, and follow the team\u2019s planning, progress and presentations in one public archive.',
  problem: projectBrief.problem,
  objectives: projectBrief.objectives.join('\n'),
  intendedUsers: projectBrief.intendedUsers,
  coreFeatures: projectBrief.coreFeatures.join('\n'),
  roles: {
    'Divyansh Tripathi': 'Role to be assigned',
    'Mehardeep Singh': 'Role to be assigned',
    'Vidit Gupta': 'Role to be assigned',
    'Lavish Gambhir': 'Role to be assigned',
  },
}
