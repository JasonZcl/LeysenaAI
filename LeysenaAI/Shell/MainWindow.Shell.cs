using System.IO;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Threading;

namespace LeysenaAI;

public partial class MainWindow
{
    private void TitleBar_MouseLeftButtonDown(object sender, MouseButtonEventArgs e)
    {
        if (e.ClickCount == 2)
            ToggleMaximized();
        else if (WindowState == WindowState.Normal && e.LeftButton == MouseButtonState.Pressed)
            DragMove();
    }

    private void ToggleMaximized() =>
        WindowState = WindowState == WindowState.Maximized ? WindowState.Normal : WindowState.Maximized;

    private void Appearance_Click(object sender, RoutedEventArgs e)
    {
        if (sender is Button { ContextMenu: { } menu } button)
        {
            AppearanceError.Visibility = Visibility.Collapsed;
            menu.PlacementTarget = button;
            menu.IsOpen = true;
        }
    }

    private void SetAppearance_Click(object sender, RoutedEventArgs e)
    {
        if (sender is not MenuItem { Tag: Appearance appearance })
            return;

        AppearanceButton.ContextMenu.IsOpen = false;
        try
        {
            _workspace.SetAppearance(appearance);
            if (Application.Current is App app)
                app.ApplyAppearance(appearance);
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
        {
            AppearanceError.Visibility = Visibility.Visible;
        }
        UpdateAppearanceLabel();
    }

    private void UpdateAppearanceLabel()
    {
        AppearanceLabel.Text = _workspace.Appearance == Appearance.Dark ? "深色" : "标准";
        foreach (var item in AppearanceButton.ContextMenu.Items.OfType<MenuItem>())
            item.IsChecked = item.Tag is Appearance choice && choice == _workspace.Appearance;
    }

    private void Minimize_Click(object sender, RoutedEventArgs e) => WindowState = WindowState.Minimized;
    private void Maximize_Click(object sender, RoutedEventArgs e) => ToggleMaximized();
    private void Close_Click(object sender, RoutedEventArgs e) => Close();

    private void New_Click(object sender, RoutedEventArgs e)
    {
        _workspace.NewConversation();
        FocusDraft();
    }

    private void Home_Click(object sender, RoutedEventArgs e) => _workspace.OpenHome();
    private void Tasks_Click(object sender, RoutedEventArgs e) => _workspace.OpenTasks();
    private void Artifacts_Click(object sender, RoutedEventArgs e) => _workspace.OpenArtifacts();
    private void Library_Click(object sender, RoutedEventArgs e) => _workspace.OpenLibrary();
    private void Schedules_Click(object sender, RoutedEventArgs e) => _workspace.OpenSchedules();

    private void TaskFilter_Changed(object sender, SelectionChangedEventArgs e)
    {
        if (_workspace != null && sender is ComboBox filter)
            _workspace.TaskFilter = (filter.SelectedItem as ComboBoxItem)?.Tag as ReplyState?;
    }

    private void Conversation_Click(object sender, RoutedEventArgs e)
    {
        if (sender is Button { DataContext: Conversation conversation })
        {
            var fromSearch = _workspace.IsSearchingHistory;
            if (fromSearch) _workspace.HistoryQuery = "";
            OpenProjectConversation(conversation);
            if (fromSearch && !_workspace.HasActiveProject) RevealSidebarSelection();
        }
    }

    private void Task_Click(object sender, RoutedEventArgs e)
    {
        if (sender is FrameworkElement { DataContext: TaskEntry task })
        {
            _workspace.OpenConversation(task.Conversation);
            Dispatcher.BeginInvoke(() =>
            {
                if (MessageList.ItemContainerGenerator.ContainerFromItem(task.Reply) is FrameworkElement container)
                    container.BringIntoView(new Rect(0, 0, container.ActualWidth, Math.Min(100, container.ActualHeight)));
            }, DispatcherPriority.Loaded);
        }
    }

    private void Settings_Click(object sender, RoutedEventArgs e) => OpenModelSettings(add: false);

    private void PlanSetup_Click(object sender, RoutedEventArgs e) => OpenPlanSetup();

    internal void OpenPlanSetup() => ShowModelSettings(window => window.SelectPlanSetup());

    private void Proxy_Click(object sender, RoutedEventArgs e)
    {
        ModelPickerPopup.IsOpen = false;
        new ProxySettingsWindow(_workspace) { Owner = this }.ShowDialog();
    }

    internal void OpenModelSettings(bool add) =>
        ShowModelSettings(add ? window => window.AddConnection() : null);

    private void ShowModelSettings(Action<ModelSettingsWindow>? onLoaded)
    {
        ModelPickerPopup.IsOpen = false;
        var window = new ModelSettingsWindow(_workspace) { Owner = this };
        if (onLoaded != null)
            window.Loaded += (_, _) => onLoaded(window);
        window.ShowDialog();
        ComposerModelPicker.ResetCatalog();
    }

    private void ModelPicker_Click(object sender, RoutedEventArgs e)
    {
        CloseComposerMenu();
        ModelPickerPopup.IsOpen = !ModelPickerPopup.IsOpen;
        if (ModelPickerPopup.IsOpen)
            ComposerModelPicker.Open(_workspace);
    }

    private void AcceptComposerModel()
    {
        ModelPickerPopup.IsOpen = false;
        FocusDraft();
    }

    private void DismissComposerModel()
    {
        ModelPickerPopup.IsOpen = false;
        ModelPickerButton.Focus();
    }

    private void Window_PreviewKeyDown(object sender, KeyEventArgs e)
    {
        if (e.Key == Key.Escape)
        {
            HandleEscape(sender, e);
            return;
        }

        if (Keyboard.Modifiers != ModifierKeys.Control || IsModelPickerFocused)
            return;

        switch (e.Key)
        {
            case Key.B:
                e.Handled = true;
                SetSidebarCollapsed(SidebarPanel.IsVisible);
                break;
            case Key.K:
                e.Handled = true;
                FocusConversationSearch();
                break;
            case Key.N:
                e.Handled = true;
                New_Click(sender, e);
                break;
            case Key.F:
                e.Handled = true;
                if (_workspace.ShowSchedules)
                    SchedulesPage.FocusSearch();
                else
                    FocusConversationSearch();
                break;
        }
    }

    private bool IsModelPickerFocused => ModelPickerPopup.IsOpen && ComposerModelPicker.IsKeyboardFocusWithin;

    private void HandleEscape(object sender, KeyEventArgs e)
    {
        if (HistorySearchBox.IsKeyboardFocusWithin && HistorySearchBox.Text.Length > 0)
        {
            e.Handled = true;
            ClearHistorySearch_Click(sender, e);
        }
        else if (VoicePanel.IsVisible)
        {
            e.Handled = true;
            CloseVoicePanel();
        }
        else if (ModelPickerPopup.IsOpen)
        {
            if (IsModelPickerFocused) return;
            e.Handled = true;
            DismissComposerModel();
        }
        else if (!ComposerCommandPopup.IsOpen && _workspace.IsRunningHere)
        {
            e.Handled = true;
            _workspace.Stop();
        }
    }
}
