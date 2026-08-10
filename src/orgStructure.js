// Static Adiance + VMukti reporting hierarchy, hand-built from the org-chart
// PDFs the admin supplied (refreshed from a fuller pair of charts - see the
// per-node notes below for what changed). Neither chart has emails — people
// were matched to their real Claude/TMS email by name, confirmed with the
// admin directly. There is no HR data feed backing this: when someone
// joins, leaves, or changes teams, this file needs a manual update.
//
// Each node: { name, email? (only if this node is also a real person with
// Claude/TMS data), isTeam? (true if this node is a real competing unit on
// the Teams leaderboard - see collectLeaderboardTeams()), children? (direct
// reports / sub-teams) }. Chart-only people with no matching Claude account
// are omitted entirely — per the standing rule that only users with Claude
// accounts appear on the dashboard. Anyone whose email isn't found anywhere
// in either tree falls through to "unassigned" — the expected fallback, not
// an error state.
//
// isTeam marks the actual competing units for the Teams leaderboard - not
// every tree level is one (e.g. "TORQUE" is a division containing two real
// teams, Full Stack and IT Support, so TORQUE itself isn't marked).

export const ORG_TREES = {
  adiance: {
    label: 'Adiance',
    children: [
      {
        // "Alchemy" prefix = this team's TMS department name (admin
        // correction); Abhi specifically is TMS-tagged "Torque AI" within it.
        name: "Alchemy Karan Gill's Team",
        email: 'karan@adiance.com',
        isTeam: true,
        children: [
          { name: 'Abhi Parmar', email: 'abhi@adiance.com' }, // Lead AI/ML Developer - TMS dept "Torque AI"
          { name: 'Novatek', email: 'novatek@adiance.com' }, // shared/service account, not a named chart person
          { name: 'Augentix', email: 'augentix@adiance.com' }, // shared/service account, not a named chart person
        ],
      },
      {
        name: 'Accounts',
        isTeam: true,
        // Cross-domain: the Adiance chart's Accounts box is a @vmukti.com account.
        children: [{ name: 'Accounts', email: 'accounts@vmukti.com' }],
      },
      {
        name: 'Production',
        email: 'parimal@adiance.com', // Parimal Sir
        isTeam: true,
        children: [{ name: 'Rudrakumar Patel', email: 'rudra@adiance.com' }], // Junior Hardware Engineer
      },
      {
        name: 'TORQUE',
        children: [
          {
            // "Torque" prefix = this team's TMS department name (admin correction).
            name: 'Torque Full Stack',
            email: 'rahul@adiance.com', // Rahul Vadhiya, Full Stack Developer - Lead
            isTeam: true,
            children: [
              { name: 'Naitik', email: 'naitik@adiance.com' }, // Naitik Hiteshbhai Desai
              { name: 'Poojan', email: 'poojan@adiance.com' }, // Poojan Shah
              { name: 'Yogesh Jaru', email: 'yogesh.j@adiance.com' },
              { name: 'Jenil', email: 'jenil@adiance.com' }, // new - Jr. Full Stack Developer, was previously unassigned
              { name: 'Purvesh Prajapati', email: 'purvesh@adiance.com' }, // moved here per admin correction (was leading IT Support)
            ],
          },
          {
            // Renamed from "IT Support" - Purvesh moved to Full Stack above,
            // so this is now just Tech's own single-person team.
            name: 'Support Team',
            email: 'tech@adiance.com',
            isTeam: true,
          },
        ],
      },
      {
        name: 'Marketing',
        isTeam: true,
        children: [{ name: 'Shivam Javiya', email: 'shivam@adiance.com' }], // Jr. Marketing Executive
      },
      {
        // new branch - the chart's HR lead (Jeel Chvada) has no Claude
        // account; hr@adiance.com is a shared HR inbox, not attributed to
        // one named person (confirmed with the admin).
        name: 'HR',
        isTeam: true,
        children: [{ name: 'HR', email: 'hr@adiance.com' }],
      },
    ],
  },
  vmukti: {
    label: 'VMukti',
    children: [
      {
        // Mihir Lalwani merged in as a second member (admin correction) -
        // previously his own separate team.
        name: 'Strategic Operations & Delivery',
        email: 'mihirl@vmukti.com', // Mihir Lalwani, Head of Technical Production
        isTeam: true,
        children: [{ name: 'Dhananjay Sakharkar', email: 'dhananjays@vmukti.com' }], // Executive - Govt Sales & Project Delivery
      },
      {
        name: 'Sales',
        children: [
          {
            // Merged with the old "General Sales" team (admin correction):
            // Tenders leads Pransu/Rudra as his own sub-group, Roshan is a
            // separate direct member of this same team - no overall single
            // team lead was specified, so this node carries no email/TL.
            name: 'Retail Sales',
            isTeam: true,
            children: [
              {
                name: 'Tenders',
                email: 'tenders@vmukti.com',
                children: [
                  { name: 'Pransu', email: 'pransu@vmukti.com' },
                  { name: 'Rudra Chudasama', email: 'rudrachudasama@vmukti.com' },
                ],
              },
              { name: 'Roshan Oraon', email: 'roshan@vmukti.com' }, // Sales Specialist (B2G)
            ],
          },
        ],
      },
      {
        name: 'R&D',
        children: [
          {
            name: 'DevOps',
            email: 'vivek@vmukti.com', // Vivek Kshatriya, Sr. DevOps Engineer
            isTeam: true,
            children: [{ name: 'Dilip Goswami', email: 'dilip.g@vmukti.com' }],
          },
          {
            name: 'Full Stack',
            email: 'rahuls@vmukti.com', // Rahul Sukalkar, Senior .Net Developer
            isTeam: true,
            // Org membership isn't always the same as email domain - Jayesh
            // is org-chart-listed under VMukti R&D despite an @adiance.com
            // address (confirmed pattern, not a mistake).
            children: [{ name: 'Jayesh', email: 'jayesh.p@adiance.com' }],
          },
          {
            name: 'AIML',
            email: 'nilesh.p@vmukti.com', // Nilesh Patil, AI/ML Developer
            isTeam: true,
          },
          {
            name: "Harsh Chavda's Team",
            email: 'harsh.Chavda@vmukti.com', // Harsh Chavda, DevOps Engineer
            isTeam: true,
            children: [
              { name: 'Abhigyan', email: 'abhigyan@vmukti.com' },
              { name: 'Nandini', email: 'nandini@vmukti.com' }, // AI/ML Intern
            ],
          },
        ],
      },
    ],
  },
};

/** Every email present anywhere in a node's subtree (including itself). */
export function collectTreeEmails(node) {
  const emails = [];
  if (node.email) emails.push(node.email.toLowerCase());
  for (const child of node.children || []) {
    emails.push(...collectTreeEmails(child));
  }
  return emails;
}

let mappedEmailSet = null;

function buildMappedEmailSet() {
  const set = new Set();
  for (const orgKey of Object.keys(ORG_TREES)) {
    for (const child of ORG_TREES[orgKey].children) {
      for (const email of collectTreeEmails(child)) set.add(email);
    }
  }
  return set;
}

/** True if this email appears anywhere in either org's tree. */
export function isMappedEmail(email) {
  if (!mappedEmailSet) mappedEmailSet = buildMappedEmailSet();
  return mappedEmailSet.has(String(email || '').toLowerCase());
}

function slugify(str) {
  return String(str)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)/g, '');
}

function findTeamNodes(node, orgKey, out) {
  if (node.isTeam) {
    out.push({
      id: `${orgKey}-${slugify(node.name)}`,
      name: node.name,
      org: orgKey,
      // Resolved to a display name by the caller against live member data
      // (the tree only knows structure, not current names/overrides).
      tlEmail: node.email ? node.email.toLowerCase() : null,
      emails: collectTreeEmails(node),
    });
  }
  for (const child of node.children || []) {
    findTeamNodes(child, orgKey, out);
  }
}

/**
 * Every `isTeam`-marked node across both orgs, flattened - these are the
 * actual competing units on the Teams leaderboard (a division like "TORQUE"
 * containing two real teams is not itself one). Each: { id, name, org,
 * tlEmail, emails }.
 */
export function collectLeaderboardTeams() {
  const out = [];
  for (const orgKey of Object.keys(ORG_TREES)) {
    for (const child of ORG_TREES[orgKey].children) {
      findTeamNodes(child, orgKey, out);
    }
  }
  return out;
}
