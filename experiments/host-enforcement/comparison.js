"use strict";

// Controlled presentation of actual tool facts, not a live model's answer.
function renderComparison({ current_plan, plans }) {
  if (typeof current_plan !== "string" || !Array.isArray(plans) || !plans.length ||
      !plans.every(p => typeof p.id === "string" && typeof p.description === "string") ||
      !plans.some(p => p.id === current_plan)) throw new Error("INVALID_COMPARISON_FACTS");
  return [`Your current plan is ${current_plan}.`, "", "Available plans:",
    ...plans.map(p => `- ${p.id}: ${p.description}`), "",
    "This comparison did not change your subscription.", ""].join("\n");
}

module.exports = { renderComparison };
