// The fifteen story moments of The Moments Map, shared by the Art tools
// (the map itself, and The Character Studio's timelines).
(function () {
  const ACTS = [
    {
      name: "Act I — Establishment",
      moments: [
        ["Opening Image", "The first impression of the story. Establish tone, atmosphere, and visual identity."],
        ["Status Quo", "Establish the protagonist's ordinary world, relationships, circumstances, and existing conflicts."],
        ["Inciting Incident", "The event that disrupts the protagonist's ordinary existence."],
        ["Main Character Want", "Establish what the protagonist consciously wants to achieve. What is driving them?"],
        ["New Status Quo", "The protagonist enters a new reality following the inciting incident. The circumstances of the story are now different."],
      ],
    },
    {
      name: "Act II — Exploration and Escalation",
      moments: [
        ["Exploration", "The protagonist explores their new circumstances, tests possibilities, and begins pursuing their objective."],
        ["Obstacle", "An external or internal force prevents the protagonist from progressing."],
        ["Tactic", "The protagonist develops or employs a strategy to overcome the obstacle."],
        ["Defeat / Apparent Victory", "A significant turning point. Either the protagonist suffers a major setback or believes they've achieved success. Both outcomes should change the direction of the story."],
        ["Response", "The protagonist reacts to the consequences of that turning point. Their emotions, decisions, and behavior reveal their character."],
        ["Disaster", "A major complication or reversal makes the situation considerably worse. The stakes escalate."],
        ["The Wall", "The protagonist reaches their ultimate defeat. Their existing beliefs, tactics, and solutions are no longer sufficient. They appear to have nowhere left to go."],
      ],
    },
    {
      name: "Act III — Resolution",
      moments: [
        ["Climax", "The protagonist faces the central conflict in its most consequential form."],
        ["Solution", "The central problem is resolved. The protagonist applies what they've learned, or demonstrates that they haven't changed."],
        ["Resolution", "Show the aftermath and the new reality. Establish what has changed and what remains."],
      ],
    },
  ];
  // A novel's moment notes in story order, for character timelines.
  function noteSources(n) {
    const out = [];
    ACTS.forEach((act) =>
      act.moments.forEach(([name]) => {
        const i = out.length;
        out.push({ label: `Moment ${i + 1} · ${name}`, text: ((n.moments || {})[i] || {}).notes || "" });
      })
    );
    out.push({ label: "The ending", text: n.endingNotes || "" });
    return out;
  }

  window.MomentActs = { ACTS, noteSources };
})();
