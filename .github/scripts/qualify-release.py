"""Run the release tests with an independent inventory, including successful completion."""
import importlib.machinery
import importlib.util
import sys
import unittest
from pathlib import Path

EXPECTED = {
    "OfflineTokensTests.test_bad_dictionary_stays_untouched",
    "OfflineTokensTests.test_probe_and_count_read_only_isolated_copies",
    "PublisherTests.test_publisher_accepts_tested_archive_and_manual_tag_rerun",
    "PublisherTests.test_check_new_jobs_and_provenance_by_actual_effect",
    "PublisherTests.test_publisher_requires_matching_run_identity_before_download",
    "PublisherTests.test_publisher_requires_a_successful_run_and_verification_job",
    "PublisherTests.test_publisher_requires_successful_platform_steps_from_the_selected_bundle",
    "PublisherTests.test_every_platform_phase_is_unique_complete_and_required",
    "PublisherTests.test_publisher_reads_later_platform_job_pages_and_rejects_an_incomplete_inventory",
    "PublisherTests.test_publisher_binds_the_receipt_and_downloaded_bytes_before_handoff",
    "ReleaseTests.test_git_clean_conversion_and_byte_controls",
    "ReleaseTests.test_archive_uses_committed_bytes_and_detects_modified_install",
    "ReleaseTests.test_publisher_reads_current_source_despite_matching_bytecode",
    "ReleaseTests.test_qualifier_reads_current_test_file_despite_matching_bytecode",
}


class Receipt(unittest.TextTestResult):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self.passed = []

    def addSuccess(self, test):
        super().addSuccess(test)
        self.passed.append(test.id().removeprefix("release_tests."))


class SourceOnlyLoader(importlib.machinery.SourceFileLoader):
    """Test the current file even when an older cache has its size and timestamp."""

    def get_code(self, fullname):
        return self.source_to_code(self.get_data(self.path), self.path)


path = Path(__file__).with_name("test-release.py")
loader = SourceOnlyLoader("release_tests", str(path))
spec = importlib.util.spec_from_file_location(loader.name, path, loader=loader)
module = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = module
spec.loader.exec_module(module)
result = unittest.TextTestRunner(resultclass=Receipt, verbosity=2).run(
    unittest.defaultTestLoader.loadTestsFromModule(module))
if not result.wasSuccessful() or result.testsRun != len(EXPECTED) or set(result.passed) != EXPECTED:
    raise SystemExit("Release test inventory mismatch or failures: " + repr(EXPECTED ^ set(result.passed)))
