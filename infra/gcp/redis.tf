resource "google_redis_instance" "cache" {
  name               = "${var.service_name}-redis"
  tier               = var.redis_tier
  memory_size_gb     = var.redis_memory_size_gb
  region             = var.region
  authorized_network = google_compute_network.main.id
  connect_mode       = "PRIVATE_SERVICE_ACCESS"
  auth_enabled       = var.redis_auth_enabled
  redis_version      = var.redis_version
  labels             = local.labels

  depends_on = [google_service_networking_connection.private_vpc]
}
