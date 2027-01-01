import type { GraphData, Paper } from '../../types';
import type { GraphMode } from './graphPresentation';

export interface SigmaGraphViewProps {
  onStatsChange?: (stats: GraphStats) => void;
  graphData: GraphData;
  selectedPaper: Paper | null;
  highlightedPapers: Set<string>;
  papers: Paper[];
  onNodeClick: (paper: Paper) => void;
  showLabels: boolean;
  edgeOpacity: number;
  minCitations: number;
  yearFilter: [number, number] | null;
  graphMode: GraphMode;
  pathEdgeKeys: Set<string>;
}

export interface GraphStats {
  nodes: number;
  edges: number;
  avgCitations: number;
  yearRange: [number, number];
}
