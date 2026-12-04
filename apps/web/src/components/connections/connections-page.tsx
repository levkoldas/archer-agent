"use client";

import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ConnectionsView } from "@/components/connections-view";
import { AgentConnectionsPanel } from "./agents/agent-connections-panel";
import { A2aTaskList } from "./activity/a2a-task-list";

/**
 * Connections workspace (§18.1): protocol-aware sections. MCP "Data & Tools"
 * and A2A "Agents" are separate protocol domains sharing coherent status
 * presentation; MCP tool counts are never merged with A2A skill counts.
 */
export function ConnectionsPageContent() {
  return (
    <Tabs defaultValue="overview" className="w-full">
      <TabsList>
        <TabsTrigger value="overview">Overview</TabsTrigger>
        <TabsTrigger value="mcp">Data &amp; Tools</TabsTrigger>
        <TabsTrigger value="agents">Agents</TabsTrigger>
        <TabsTrigger value="activity">Activity</TabsTrigger>
      </TabsList>
      <TabsContent value="overview" className="mt-4">
        <ConnectionsView />
      </TabsContent>
      <TabsContent value="mcp" className="mt-4">
        <ConnectionsView />
      </TabsContent>
      <TabsContent value="agents" className="mt-4">
        <AgentConnectionsPanel />
      </TabsContent>
      <TabsContent value="activity" className="mt-4">
        <A2aTaskList />
      </TabsContent>
    </Tabs>
  );
}
