import armyCompositionData from "@/data/armyComposition.json";
import type { WarMapFactionResources } from "@/lib/api";
import { armyResourceMeta, type ArmyResourceMeta } from "@/lib/stats";

interface ArmyCompositionTemplate {
  name: string;
  factionTemplateId: number;
  resources: Array<{ categoryId: string; count: number }>;
}

const COMPOSITION_TEMPLATES = (
  armyCompositionData as { templates: Record<string, ArmyCompositionTemplate> }
).templates;

export interface ActualResourceRow extends ArmyResourceMeta {
  count: number;
}

export interface AssaultTeamRow {
  commandNodeTemplateId: number;
  name: string;
  count: number;
}

export interface FactionResourceBreakdown {
  factionTemplateId: number;
  assaultTeamCount: number;
  assaultTeams: AssaultTeamRow[];
  actualResources: ActualResourceRow[];
}

export function formatCommandNodeTemplateName(name: string): string {
  const normalized = name.replace(/_/g, " ").trim();
  if (!normalized) return "Unknown";
  if (normalized.toLowerCase() === "hq") return "HQ";
  return normalized
    .split(/\s+/)
    .map((part) => (part.length <= 2 ? part.toUpperCase() : part.charAt(0).toUpperCase() + part.slice(1)))
    .join(" ");
}

export function getFactionResourceBreakdowns(
  resources: WarMapFactionResources[] | undefined,
): FactionResourceBreakdown[] {
  return (resources ?? []).map((faction) => {
    const assaultTeams = (faction.assaultTeams ?? [])
      .map((team) => {
        const template = COMPOSITION_TEMPLATES[String(team.commandNodeTemplateId)];
        return {
          commandNodeTemplateId: team.commandNodeTemplateId,
          name: template
            ? formatCommandNodeTemplateName(template.name)
            : `Template ${team.commandNodeTemplateId}`,
          count: team.count,
        };
      })
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));

    const actualResources = (faction.resources ?? [])
      .map((resource) => ({
        ...armyResourceMeta(resource.armyResourceCategoryId),
        count: resource.count,
      }))
      .sort((a, b) => a.groupOrder - b.groupOrder || a.order - b.order);

    return {
      factionTemplateId: faction.factionTemplateId,
      assaultTeamCount:
        faction.assaultTeamCount ?? assaultTeams.reduce((sum, team) => sum + team.count, 0),
      assaultTeams,
      actualResources,
    };
  });
}
