# Redis is an external provider now. See docs/development.md#external-redis.
# Terraform forgets the old Memorystore instance and its URL secret version without deleting them,
# so an apply doesn't cut off running instances. Delete both with gcloud after the cutover.
removed {
  from = google_redis_instance.cache

  lifecycle {
    destroy = false
  }
}

removed {
  from = google_secret_manager_secret_version.redis_url

  lifecycle {
    destroy = false
  }
}
