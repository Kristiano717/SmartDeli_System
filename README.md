# SmartRoute: Dynamic Food Delivery Optimization

SmartRoute is a Pune food-delivery simulation built around a real OpenStreetMap road graph. It assigns orders to riders, plans pickup and drop-off stops, animates riders along road routes, and supports traffic and road-closure rerouting.

## How a delivery is planned

1. **Batch orders.** The standard simulation uses K-Means to group nearby restaurant pickups (up to three orders per batch, with a 2 km clustering radius). Outliers remain individual batches.
2. **Assign riders.** The standard simulation uses Greedy Nearest to assign batches to available riders. The comparison simulation also offers Hungarian matching.
3. **Sequence stops.** Greedy sequencing chooses the next nearby stop while preserving pickup-before-delivery order. The comparison simulation uses 2-Opt to improve the stop sequence.
4. **Find road paths.** The routing engine calculates paths over the road graph and returns map waypoints. Riders advance along those points each simulation tick. Traffic events and road closures can trigger rerouting.

## Routing choices

| Algorithm | What it does | Rider-navigation notes |
| --- | --- | --- |
| Dijkstra | Finds the lowest travel-cost route through the graph. | Reliable weighted routing; the dynamic router can select it when traffic is high. |
| A* | Uses a goal-directed heuristic to search fewer roads while finding a shortest path. | The dynamic router uses it for most trips, including longer trips. |
| BFS | Finds a route with the fewest road segments. | Does not minimize travel time or physical distance. |
| DFS | Searches deeply along one branch before backtracking. | Does not optimize route length or travel time. |
| Greedy best-first | Chooses the next road using estimated closeness to the destination. | Fast, but may choose a longer route. |
| Bellman–Ford | Relaxes every edge repeatedly; handles negative weights. | Same route as Dijkstra here, but much slower. Shown in comparisons, not offered for rider navigation. |
| Floyd–Warshall | Computes shortest paths between every pair of nodes in a corridor subgraph, then reads off the trip. | Selectable in Manual mode. See [Floyd–Warshall on a corridor](#floydwarshall-on-a-corridor). |

In **Dynamic** routing mode, SmartRoute chooses A* or Dijkstra according to trip distance and traffic. In **Manual** mode, the selected algorithm is used when a route is calculated; if it cannot find a route for a leg, that leg falls back to Dijkstra. BFS, DFS, and Greedy are included for comparison and are not generally good choices for fastest real-world delivery.

### Floyd–Warshall on a corridor

Floyd–Warshall is O(V³). On the full road graph (~7,800 nodes) that is about 4.7 × 10¹¹ steps, so a single route would take far too long. Instead, for each trip SmartRoute:

1. Takes the nodes within 400 m of the straight line between start and destination (at most 1,200 nodes, closest to the line first).
2. Runs Floyd–Warshall over that subgraph (SciPy's compiled implementation, with predecessors so the path can be rebuilt).
3. If the start and destination are not connected inside the band, widens it to 700 m, then 1,000 m.

Inside the band the route is optimal. Roads outside it are ignored, so the route can be slightly longer than Dijkstra's: on random 1.5–4.5 km trips it averaged about 1.4% more travel time, and a few long cross-city trips find no route at all (the simulation then uses Dijkstra for that leg). A trip typically takes 0.3–1.5 s, so the simulation is noticeably slower when Floyd–Warshall is selected in Manual mode (each rider's route has several legs).

## Other algorithms

- **FoodMatch batching** groups orders with compatible pickup and delivery locations; it is used by the comparison simulation.
- **Hungarian assignment** considers rider-to-batch pairings together; it is used by the comparison simulation.
- **Held–Karp** computes an optimal stop order for small cases and is used in analysis/benchmarks.
- **CVRPTW (OR-Tools)** is available as an optional fleet optimizer, but is disabled by default in the standard simulation.
- **Bellman–Ford** and **Floyd–Warshall** appear in the routing comparisons; neither is used by the Dynamic router.

## Comparing algorithms

- **Route Explorer** (`http://127.0.0.1:5173/#/routes`, or the 🗺️ Route Explorer button in the dashboard header) shows each routing algorithm on its own map for the same trip: its route, the nodes it explored, and its distance, travel time, nodes explored, compute time, road segments and how much longer it is than the shortest route. Pick a preset corridor or click a start and destination on any map; ⤢ Expand opens a larger map for one algorithm.
- **Algorithm Race** compares the same metrics as cards, with notes on which algorithm wins for which kind of problem.
- **Multi-Stop TSP** compares stop-sequencing algorithms (Greedy, 2-Opt, Held–Karp).
- **Side-by-Side Benchmark** runs two full simulations with different batching, assignment and sequencing strategies.

## Map coverage and data

- The road graph (`data/pune_india_graph.graphml`) covers roughly a 4 km radius around central Pune (about lat 18.485–18.557, lng 73.817–73.892).
- Routes start and end at the nearest road node. In the Route Explorer, a point picked outside the road network is drawn with a dashed line to the road point actually used, and a warning shows how far away it is.
- Restaurants are the 252 real OpenStreetMap restaurants in `data/pune_india_restaurants.csv`, from the same download as the road graph. Each is labelled with its nearest central-Pune area (Deccan Gymkhana, Kasba Peth, Camp, and so on). Restaurants more than 150 m from a drivable road are skipped. The hand-made suburb zones in `pune_data.py` are only used if that file is missing.
- Riders start on a random road node.

## Distance and batching assumptions

Generated customer locations are placed 2–4 km from their restaurant, on the nearest road node to a random point at that distance. The 2 km K-Means radius only controls which restaurant pickups can share a batch; it is not a maximum rider-route distance. The standard simulation has no global route-distance cap.

## Run locally

### Backend

```bash
cd backend
pip install -r requirements.txt
python -m uvicorn main:app --host 127.0.0.1 --port 8000
```

The API is available at `http://127.0.0.1:8000`.

### Frontend

```bash
cd frontend
npm install
npm run dev
```

Vite prints the local URL, usually `http://127.0.0.1:5173`.

## Run benchmarks

```bash
cd backend
python experiments/benchmark_engine.py
```

## Delivery reliability behavior

- A rider stays assigned until all of its active orders are delivered.
- Route planning does not silently omit a failed road segment.
- Pickup and delivery stops are associated with their specific orders, including when orders share map nodes.
- If a route cannot be found, the rider keeps the delivery, retries routing, and the rider panel displays a warning.
