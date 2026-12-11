resource "random_password" "database_password" {
  length           = 32
  special          = true
  override_special = "_%@-"
}

resource "google_sql_database_instance" "postgres" {
  name                = "${var.service_name}-postgres"
  region              = var.region
  database_version    = var.postgres_version
  deletion_protection = var.deletion_protection

  settings {
    edition           = var.cloud_sql_edition
    tier              = var.cloud_sql_tier
    availability_type = var.cloud_sql_availability_type
    disk_type         = "PD_SSD"
    disk_size         = var.cloud_sql_disk_size_gb
    disk_autoresize   = true

    backup_configuration {
      enabled                        = true
      point_in_time_recovery_enabled = true
      transaction_log_retention_days = 7

      backup_retention_settings {
        retained_backups = 14
        retention_unit   = "COUNT"
      }
    }

    ip_configuration {
      ipv4_enabled                                  = false
      private_network                               = google_compute_network.main.id
      enable_private_path_for_google_cloud_services = true
    }

    maintenance_window {
      day          = 7
      hour         = 7
      update_track = "stable"
    }
  }

  lifecycle {
    precondition {
      condition     = var.cloud_sql_edition != "ENTERPRISE_PLUS" || !(startswith(var.cloud_sql_tier, "db-custom-") || contains(["db-f1-micro", "db-g1-small"], var.cloud_sql_tier))
      error_message = "Cloud SQL ENTERPRISE_PLUS cannot use db-custom-* or shared-core tiers. Use ENTERPRISE with those tiers, or choose an Enterprise Plus tier."
    }
  }

  depends_on = [google_service_networking_connection.private_vpc]
}

resource "google_sql_database" "app" {
  name     = var.database_name
  instance = google_sql_database_instance.postgres.name
}

resource "google_sql_user" "app" {
  name     = var.database_user
  instance = google_sql_database_instance.postgres.name
  password = random_password.database_password.result
}
