"""
Order Generation System
Generates delivery orders across Pune using real restaurant data.
"""
import os
import random
import math
import uuid
from datetime import datetime, timedelta
import pandas as pd

try:
    import osmnx as ox
except ImportError:
    ox = None

from sklearn.cluster import KMeans
from road_network import PUNE_BOUNDS, get_nearest_node, get_node_coords, DATA_DIR

try:
    from pune_data import get_all_restaurants, get_zone_center
    PUNE_DATA_AVAILABLE = True
except ImportError:
    PUNE_DATA_AVAILABLE = False

RESTAURANTS_FILE = os.path.join(DATA_DIR, "restaurants.csv")
# Hotspot zone names loosely based on Pune areas
ZONE_NAMES = ["Hinjewadi", "Baner", "Kothrud", "Viman Nagar", "Wakad", "Kharadi"]


# Real localities inside the central-Pune road graph, used to label OSM restaurants.
PUNE_CENTRAL_AREAS = {
    "Shivajinagar": (18.5314, 73.8446),
    "Deccan Gymkhana": (18.5167, 73.8406),
    "Model Colony": (18.5308, 73.8290),
    "Kasba Peth": (18.5196, 73.8573),
    "Swargate": (18.5018, 73.8636),
    "Camp": (18.5158, 73.8786),
    "Pune Junction": (18.5289, 73.8744),
    "Koregaon Park": (18.5362, 73.8890),
    "Yerawada": (18.5526, 73.8800),
    "Erandwane": (18.5089, 73.8291),
    "Bibwewadi": (18.4870, 73.8640),
}


def _nearest_pune_area(lat, lng):
    return min(PUNE_CENTRAL_AREAS, key=lambda name: _haversine_m(lat, lng, *PUNE_CENTRAL_AREAS[name]))


def _load_or_download_restaurants(city_name="Pune, India"):
    """Download real restaurants from OSM or load from cache."""
    clean_name = city_name.replace(", ", "_").replace(" ", "_").lower()
    rest_file = os.path.join(DATA_DIR, f"{clean_name}_restaurants.csv")

    # For Pune, prefer the real OSM restaurants cached from the same 4 km download as
    # the road graph: they all sit on the network. The pune_data zones are suburbs
    # (Hinjewadi, Wakad, Baner...) outside the graph, so riders stopped kilometres
    # short of those restaurant markers.
    if "pune" in city_name.lower() and os.path.exists(rest_file):
        restaurants = pd.read_csv(rest_file).to_dict('records')
        for r in restaurants:
            r["zone_name"] = _nearest_pune_area(r["lat"], r["lng"])
        return restaurants

    # Fallback: hand-made pune_data zones (only used when the OSM cache is missing)
    if PUNE_DATA_AVAILABLE and "pune" in city_name.lower():
        pune_restaurants = get_all_restaurants()
        if pune_restaurants:
            # Convert to expected format
            for r in pune_restaurants:
                r["restaurant_id"] = f"pune_rest_{r.get('name', '')[:10]}"
                r["lat"] = r.pop("center_lat", get_zone_center(r.get("zone", "Kothrud"))[0])
                r["lng"] = r.pop("center_lng", get_zone_center(r.get("zone", "Kothrud"))[1])
                r["zone_name"] = r.get("zone", "Unknown")
            return pune_restaurants
    
    if os.path.exists(rest_file):
        return pd.read_csv(rest_file).to_dict('records')

    if ox is None:
        raise ImportError("osmnx is required to download restaurants.")

    print(f"[SIM] Downloading real restaurant data for {city_name} from OpenStreetMap (4km radius)...")
    ox.settings.timeout = 180

    tags = {"amenity": "restaurant"}
    try:
        center = ox.geocode(city_name)
    except Exception:
        center = (18.5204, 73.8567)  # fallback

    try:
        # OSMNx 1.5+
        restaurants = ox.features_from_point(center, tags=tags, dist=4000)
    except TypeError:
        restaurants = ox.geometries_from_point(center, tags=tags, dist=4000)
    except AttributeError:
        restaurants = ox.geometries_from_point(center, tags=tags, dist=4000)

    if restaurants.empty:
        raise ValueError("No restaurants found in the specified bounding box.")

    # Convert polygons to centroids
    restaurants = restaurants.to_crs("EPSG:4326")
    centroids = restaurants.geometry.centroid

    rest_list = []
    for idx, row in restaurants.iterrows():
        name = row.get('name', 'Unknown Restaurant')
        if pd.isna(name):
            name = f"Restaurant {len(rest_list)+1}"
        
        # Get coordinates from centroid
        centroid = centroids.loc[idx]
        
        rest_list.append({
            "restaurant_id": f"R-{len(rest_list)+1:04d}",
            "name": name,
            "lat": centroid.y,
            "lng": centroid.x
        })

    df = pd.DataFrame(rest_list)

    # Compute K-Means hotspots
    print("[SIM] Clustering restaurants into hotspot zones...")
    n_clusters = min(len(ZONE_NAMES), len(df))
    kmeans = KMeans(n_clusters=n_clusters, n_init=10, random_state=42)
    df['zone_id'] = kmeans.fit_predict(df[['lat', 'lng']])
    df['zone_name'] = df['zone_id'].apply(lambda x: ZONE_NAMES[x % len(ZONE_NAMES)])

    os.makedirs(DATA_DIR, exist_ok=True)
    df.to_csv(rest_file, index=False)
    print(f"[SIM] Saved {len(df)} restaurants to {rest_file}")

    return df.to_dict('records')


def _random_location_at_distance(center_lat, center_lng, min_km=2.0, max_km=4.0):
    """Generate a random location between min_km and max_km from center."""
    dist_km = random.uniform(min_km, max_km)
    angle = random.uniform(0, 2 * math.pi)

    # 1 degree lat is ~111.32 km
    # 1 degree lng is ~111.32 * cos(lat) km
    lat_offset = (dist_km * math.cos(angle)) / 111.32
    lng_offset = (dist_km * math.sin(angle)) / (111.32 * math.cos(math.radians(center_lat)))

    lat = center_lat + lat_offset
    lng = center_lng + lng_offset

    # Clamp to Pune bounds
    lat = max(PUNE_BOUNDS["south"], min(PUNE_BOUNDS["north"], lat))
    lng = max(PUNE_BOUNDS["west"], min(PUNE_BOUNDS["east"], lng))
    return lat, lng


MAX_CUSTOMER_TRIES = 25
MAX_CUSTOMER_OFF_ROAD_M = 150


def _haversine_m(lat1, lng1, lat2, lng2):
    """Great-circle distance in metres."""
    r = 6371000
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp, dl = math.radians(lat2 - lat1), math.radians(lng2 - lng1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * r * math.asin(math.sqrt(a))


def generate_orders(G, num_orders=1000, time_span_hours=4, city_name="Pune, India"):
    """
    Generate random delivery orders using real restaurants for the selected city.
    """
    restaurants = _load_or_download_restaurants(city_name)
    if not restaurants:
        raise ValueError(f"No restaurants available for order generation in {city_name}.")

    # Skip restaurants that are far from any drivable road (inside parks, pedestrian
    # lanes, or outside the graph) so pickups happen at the restaurant marker.
    on_road = [
        r for r in restaurants
        if _haversine_m(r["lat"], r["lng"], *get_node_coords(G, get_nearest_node(G, r["lat"], r["lng"])))
        <= MAX_CUSTOMER_OFF_ROAD_M
    ]
    if on_road:
        restaurants = on_road

    orders = []
    base_time = datetime.now()

    for i in range(num_orders):
        # Pick a random restaurant (real OSM data)
        rest = random.choice(restaurants)
        
        # Customer is realistic: 2 to 4 km away. A random point can land outside the
        # downloaded road network, where the nearest node may be kilometres away and the
        # rider would stop short of the customer marker. Retry until the point is close
        # to a road, then place the customer on that road node.
        cust_lat, cust_lng, cust_node = None, None, None
        best = None
        for _ in range(MAX_CUSTOMER_TRIES):
            lat, lng = _random_location_at_distance(rest["lat"], rest["lng"], min_km=2.0, max_km=4.0)
            node = get_nearest_node(G, lat, lng)
            node_lat, node_lng = get_node_coords(G, node)
            off_road_m = _haversine_m(lat, lng, node_lat, node_lng)
            if best is None or off_road_m < best[0]:
                best = (off_road_m, node, node_lat, node_lng)
            if off_road_m <= MAX_CUSTOMER_OFF_ROAD_M:
                break
        _, cust_node, cust_lat, cust_lng = best

        # Snap restaurant to graph node
        rest_node = get_nearest_node(G, rest["lat"], rest["lng"])

        # Order time spread over time_span_hours
        time_offset = random.uniform(0, time_span_hours * 3600)
        order_time = base_time + timedelta(seconds=time_offset)

        order = {
            "order_id": f"ORD-{i+1:04d}",
            "restaurant_id": rest["restaurant_id"],
            "restaurant_name": rest["name"],
            "restaurant_zone": rest["zone_name"],
            "restaurant_lat": round(rest["lat"], 6),
            "restaurant_lng": round(rest["lng"], 6),
            "customer_lat": round(cust_lat, 6),
            "customer_lng": round(cust_lng, 6),
            "restaurant_node": rest_node,
            "customer_node": cust_node,
            "order_time": order_time.isoformat(),
            "status": "pending",  # pending, assigned, picked, delivered
            "assigned_driver": None,
            "batch_id": None,
            "is_priority": random.random() < 0.15, # 15% of orders are high priority
        }
        orders.append(order)

    # Sort by order time
    orders.sort(key=lambda o: o["order_time"])
    return orders


def get_order_stats(orders):
    """Get summary statistics for orders."""
    status_counts = {}
    for order in orders:
        status = order["status"]
        status_counts[status] = status_counts.get(status, 0) + 1

    return {
        "total_orders": len(orders),
        "status_breakdown": status_counts,
        "pending": status_counts.get("pending", 0),
        "assigned": status_counts.get("assigned", 0),
        "picked": status_counts.get("picked", 0),
        "delivered": status_counts.get("delivered", 0),
    }
